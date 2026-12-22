import type { Config, PoolEntry } from "./config.ts";
import { Session } from "./db/entities.ts";
import type { Logger } from "./logger.ts";
import { FatalError, type ContentBlock, type LlmProvider, type ToolUse } from "./llm/types.ts";
import { ctx, type ClaimedTask, type TaskQueue } from "./queue.ts";
import type { Roles } from "./roles.ts";
import { buildTools, collectResults, planSpawn } from "./tools.ts";

const toolUses = (content: ContentBlock[]) => content.filter((b): b is ToolUse => b.type === "tool_use");
const textOf = (content: ContentBlock[]) => content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

/** Цикл агента. Один и тот же для оркестратора и суб-агентов: разницу задаёт роль. */
export class TaskRunner {
  constructor(private queue: TaskQueue, private config: Config, private roles: Roles, private log: Logger) {}

  /** Выполняет задачу до результата или до паузы. */
  async run(task: ClaimedTask, agent: PoolEntry, llm: LlmProvider, signal: AbortSignal): Promise<void> {
    const role = this.roles.get(task.role);
    if (!role) throw new FatalError(`Роль "${task.role}" не описана в roles/`);

    const session = await this.#openSession(task);

    while (session.turns < this.config.limits.maxTurns) {
      signal.throwIfAborted();
      const reply = await llm.complete({
        agent,
        maxTokens: this.config.limits.maxTokens,
        system: session.system,
        tools: session.tools,
        messages: session.messages,
        signal,
      });
      const usage = { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens };
      session.turns++;
      await this.log.info("llm.turn", `Ход ${session.turns}: ${reply.stopReason}, токены ${usage.inputTokens} → ${usage.outputTokens}`, ctx(task));

      // Обрезанный или отклонённый ответ может содержать неполный вызов инструмента — его не выполняем.
      if (!["end_turn", "stop_sequence", "tool_use", "pause_turn"].includes(reply.stopReason ?? "")) {
        const details = reply.stopDetails ? ` (${reply.stopDetails})` : "";
        throw new FatalError(`Модель остановилась раньше времени: ${reply.stopReason}${details}`);
      }
      session.messages.push({ role: "assistant", content: reply.content });

      if (reply.stopReason === "pause_turn") {
        await this.queue.saveProgress(task, session, usage);
        continue;
      }
      if (reply.stopReason !== "tool_use") {
        const result = textOf(reply.content);
        if (!result) throw new FatalError("Модель вернула пустой ответ");
        await this.queue.complete(task, result, session, usage);
        await this.log.info("task.completed", `Готово: ${task.title}`, ctx(task));
        return;
      }

      const calls = toolUses(reply.content);
      const { children, rejected } = planSpawn(calls, {
        roles: this.roles,
        config: this.config,
        role,
        spawnRounds: session.spawnRounds,
      });
      for (const r of rejected) await this.log.warn("tool.rejected", r.content as string, ctx(task));

      if (children.length > 0) {
        session.spawnRounds++;
        session.pendingResults = rejected;
        await this.queue.suspend(task, session, children, usage);
        await this.log.info(
          "task.suspended",
          `Пауза, сессия сохранена. В очереди суб-агенты: ${children.map((c) => `${c.role} «${c.title}»`).join(", ")}`,
          ctx(task),
        );
        return;
      }
      session.messages.push({ role: "user", content: collectResults(calls, [], rejected) });
      await this.queue.saveProgress(task, session, usage);
    }
    throw new FatalError(`Превышен лимит ходов: ${this.config.limits.maxTurns}`);
  }

  async #openSession(task: ClaimedTask): Promise<Session> {
    const saved = await this.queue.loadSession(task.id);
    if (!saved) {
      const role = this.roles.get(task.role)!;
      const session = Object.assign(new Session(), {
        taskId: task.id,
        system: role.prompt,
        tools: buildTools(role, this.roles, this.config),
        messages: [{ role: "user", content: task.prompt }],
        pendingResults: [],
        turns: 0,
        spawnRounds: 0,
      });
      await this.queue.saveProgress(task, session);
      return session;
    }

    const last = saved.messages.at(-1)!;
    const calls = last.role === "assistant" ? toolUses(last.content as ContentBlock[]) : [];
    if (calls.length > 0) {
      // Возобновление после паузы: результаты суб-агентов читаем из базы.
      const children = await this.queue.subTasks(task.id, calls.map((c) => c.id));
      saved.messages.push({ role: "user", content: collectResults(calls, children, saved.pendingResults) });
      saved.pendingResults = [];
      await this.queue.saveProgress(task, saved);
      const done = children.filter((c) => c.status === "completed").length;
      await this.log.info("task.resumed", `Сессия восстановлена, получены результаты: ${done} из ${children.length}`, ctx(task));
    } else {
      await this.log.info("task.resumed", `Сессия восстановлена после прерывания, ход ${saved.turns}`, ctx(task));
    }
    return saved;
  }
}
