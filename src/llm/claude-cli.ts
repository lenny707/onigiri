import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { FatalError, type Completion, type CompletionRequest, type ContentBlock, type LlmProvider, type ToolDef } from "./types.ts";

type SpawnTool = Extract<ToolDef, { input_schema: unknown }>;

interface CliResult {
  is_error: boolean;
  result?: string;
  structured_output?: { action: "answer" | "spawn_agents"; answer?: string; agents?: unknown[] };
  api_error_status?: number | null;
  usage?: Record<string, number | null>;
}

/**
 * Локально установленный claude, со своим входом в аккаунт; API-ключ не нужен.
 *
 * Каждый ход — отдельный `claude -p`. Сессии на диске он не ведёт: история
 * целиком приходит из Postgres, поэтому пауза работает так же, как с API.
 * Свой инструмент в `claude -p` без MCP не передать, поэтому решение запустить
 * суб-агентов модель возвращает структурированным ответом.
 */
export class ClaudeCliProvider implements LlmProvider {
  #cwd: string | undefined;

  constructor(private env: NodeJS.ProcessEnv = cleanEnv(process.env), private bin = findClaude()) {}

  async complete(req: CompletionRequest): Promise<Completion> {
    const spawnTool = req.tools.find((t): t is SpawnTool => "input_schema" in t && t.name === "spawn_agents");
    const builtin = req.tools.some((t) => "name" in t && t.name === "web_search") ? "WebSearch" : "";
    const args = [
      "-p",
      "--output-format", "json",
      "--model", req.agent.model,
      "--system-prompt", spawnTool ? `${req.system}\n\n${spawnInstructions(spawnTool)}` : req.system,
      "--tools", builtin,
      "--permission-mode", "dontAsk",
      // Личные настройки, хуки, CLAUDE.md и MCP не должны влиять на роли.
      "--safe-mode",
      "--strict-mcp-config",
      "--no-session-persistence",
    ];
    if (builtin) args.push("--allowedTools", builtin);
    if (req.agent.effort) args.push("--effort", req.agent.effort);
    if (spawnTool) args.push("--json-schema", JSON.stringify(decisionSchema(spawnTool)));

    const { stdout, stderr, code } = await this.#exec(args, renderHistory(req.messages), req.signal);
    let out: CliResult;
    try {
      out = JSON.parse(stdout);
    } catch {
      throw new Error(`claude завершился с кодом ${code}: ${(stderr || stdout).trim().slice(0, 500)}`);
    }
    if (out.is_error) {
      const message = `claude: ${out.result ?? `код ${code}`}`;
      const status = out.api_error_status;
      // Повтор поможет только при сбое сервиса; вход и лимит подписки сами быстро не исправятся.
      if (status && (status >= 500 || status === 408)) throw new Error(message);
      throw new FatalError(message);
    }

    const usage = {
      inputTokens: (out.usage?.input_tokens ?? 0) + (out.usage?.cache_creation_input_tokens ?? 0) + (out.usage?.cache_read_input_tokens ?? 0),
      outputTokens: out.usage?.output_tokens ?? 0,
    };
    const decision = out.structured_output;
    if (spawnTool && !decision) throw new Error("claude не вернул структурированный ответ");
    if (decision?.action === "spawn_agents") {
      const call = { type: "tool_use", id: `toolu_${randomUUID()}`, name: "spawn_agents", input: { agents: decision.agents } };
      return { content: [call as ContentBlock], stopReason: "tool_use", ...usage };
    }
    const text = decision ? (decision.answer ?? "") : (out.result ?? "");
    return { content: [{ type: "text", text, citations: null }], stopReason: "end_turn", ...usage };
  }

  /** Понятная причина, по которой claude не сможет работать, или null. */
  async problem(): Promise<string | null> {
    try {
      const { stdout } = await this.#exec(["auth", "status"], "", AbortSignal.timeout(15_000));
      return JSON.parse(stdout).loggedIn ? null : `claude не авторизован. Выполните: ${this.bin.includes(" ") ? `"${this.bin}"` : this.bin} auth login`;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  #exec(args: string[], input: string, signal: AbortSignal) {
    // Пустая папка: агенту незачем видеть файлы сервера.
    this.#cwd ??= mkdtempSync(join(tmpdir(), "pipe-agent-"));
    return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      const child = spawn(this.bin, args, { cwd: this.#cwd, env: this.env, signal });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.on("error", (err: NodeJS.ErrnoException) =>
        reject(err.code === "ENOENT" ? new FatalError(`Не найден claude (${this.bin}). Установите Claude Code или задайте путь в CLAUDE_BIN`) : err),
      );
      child.on("close", (code) => resolve({ stdout, stderr, code }));
      child.stdin.on("error", () => {}); // процесс мог завершиться, не дочитав ввод
      child.stdin.end(input);
    });
  }
}

/** Сервер мог быть запущен из-под Claude Code или с ключом API: claude должен работать от своего входа. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keep = ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"];
  return Object.fromEntries(Object.entries(env).filter(([k]) => keep.includes(k) || !/^(ANTHROPIC_|CLAUDE)/.test(k)));
}

function findClaude(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  // Сюда ставит официальный установщик; у сервера этой папки может не быть в PATH.
  const local = join(homedir(), ".local/bin/claude");
  return existsSync(local) ? local : "claude";
}

const spawnInstructions = (tool: SpawnTool) => `# Как вызвать spawn_agents
${tool.description}

Отвечай только структурированным ответом. Чтобы запустить суб-агентов, верни action = "spawn_agents" и список agents. Чтобы закончить задание, верни action = "answer" и полный текст вывода в answer.`;

function decisionSchema(tool: SpawnTool) {
  const { agents } = tool.input_schema.properties as Record<string, unknown>;
  return {
    type: "object",
    properties: {
      action: { type: "string", enum: ["spawn_agents", "answer"] },
      agents,
      answer: { type: "string", description: "Итоговый вывод, если action = answer" },
    },
    required: ["action"],
  };
}

/** Первый ход — само задание. После паузы — задание и всё, что произошло с тех пор. */
export function renderHistory(messages: CompletionRequest["messages"]): string {
  const [first, ...rest] = messages;
  const task = typeof first!.content === "string" ? first!.content : JSON.stringify(first!.content);
  if (rest.length === 0) return task;
  const steps = rest.map((m) => ({
    [m.role === "assistant" ? "твой_ход" : "результаты"]:
      typeof m.content === "string"
        ? m.content
        : (m.content ?? []).map((b) => {
            if (b.type === "text") return b.text;
            if (b.type === "tool_use") return { [b.name]: b.input };
            if (b.type === "tool_result") return { ошибка: b.is_error ?? false, ответ: parseJson(b.content) };
            return b;
          }),
  }));
  return `Задание:\n${task}\n\nТы уже начал работу над ним. Ход работы в JSON:\n${JSON.stringify(steps, null, 2)}\n\nПродолжи с этого места.`;
}

function parseJson(value: unknown): unknown {
  try {
    return JSON.parse(String(value));
  } catch {
    return value;
  }
}
