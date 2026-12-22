import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { decisionReply, decisionSchema, findSpawnTool, renderHistory, runCli, spawnInstructions, textReply, wantsWebSearch, type Decision } from "./cli.ts";
import { FatalError, type Completion, type CompletionRequest, type LlmProvider } from "./types.ts";

interface CliResult {
  is_error: boolean;
  result?: string;
  structured_output?: Decision;
  api_error_status?: number | null;
  usage?: Record<string, number | null>;
}

export class ClaudeCliProvider implements LlmProvider {
  constructor(private env: NodeJS.ProcessEnv = cleanEnv(process.env), private bin = findClaude()) {}

  async complete(req: CompletionRequest): Promise<Completion> {
    const spawnTool = findSpawnTool(req.tools);
    const builtin = wantsWebSearch(req.tools) ? "WebSearch" : "";
    const args = [
      "-p",
      "--output-format", "json",
      "--model", req.agent.model,
      "--system-prompt", spawnTool ? `${req.system}\n\n${spawnInstructions(spawnTool)}` : req.system,
      "--tools", builtin,
      "--permission-mode", "dontAsk",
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
      if (status && (status >= 500 || status === 408)) throw new Error(message);
      throw new FatalError(message);
    }

    const usage = {
      inputTokens: (out.usage?.input_tokens ?? 0) + (out.usage?.cache_creation_input_tokens ?? 0) + (out.usage?.cache_read_input_tokens ?? 0),
      outputTokens: out.usage?.output_tokens ?? 0,
    };
    const decision = out.structured_output;
    if (spawnTool && !decision) throw new Error("claude не вернул структурированный ответ");
    return { ...(decision ? decisionReply(decision) : textReply(out.result ?? "")), ...usage };
  }

  async problem(): Promise<string | null> {
    try {
      const { stdout } = await this.#exec(["auth", "status"], "", AbortSignal.timeout(15_000));
      return JSON.parse(stdout).loggedIn ? null : `claude не авторизован. Выполните: ${this.bin.includes(" ") ? `"${this.bin}"` : this.bin} auth login`;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  #exec(args: string[], input: string, signal: AbortSignal) {
    const notFound = `Не найден claude (${this.bin}). Установите Claude Code или задайте путь в CLAUDE_BIN`;
    return runCli({ bin: this.bin, args, input, env: this.env, signal, notFound });
  }
}

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keep = ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"];
  return Object.fromEntries(Object.entries(env).filter(([k]) => keep.includes(k) || !/^(ANTHROPIC_|CLAUDE)/.test(k)));
}

function findClaude(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const local = join(homedir(), ".local/bin/claude");
  return existsSync(local) ? local : "claude";
}
