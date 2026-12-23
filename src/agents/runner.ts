import type { PoolConfig, PoolEntry } from "../config/schema.ts";
import { Session } from "../db/entities.ts";
import type { Logger } from "../log/logger.ts";
import { FatalError, type ContentBlock, type LlmProvider, type ToolUse } from "../llm/types.ts";
import { ctx, type ClaimedTask, type TaskQueue } from "../queue/queue.ts";
import type { Roles } from "../roles/roles.ts";
import { buildTools, collectResults, planSpawn } from "./tools.ts";

const toolUses = (content: ContentBlock[]) => content.filter((b): b is ToolUse => b.type === "tool_use");
const textOf = (content: ContentBlock[]) => content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();

export class TaskRunner {
  constructor(private queue: TaskQueue, private roles: Roles, private log: Logger) {}

  async run(task: ClaimedTask, config: PoolConfig, agent: PoolEntry, llm: LlmProvider, signal: AbortSignal): Promise<void> {
    const role = this.roles.get(task.role);
    if (!role) throw new FatalError(`Role "${task.role}" is not defined in roles/`);

    const session = await this.#openSession(task, config);

    while (session.turns < config.limits.maxTurns) {
      signal.throwIfAborted();
      const reply = await llm.complete({
        agent,
        maxTokens: config.limits.maxTokens,
        system: session.system,
        tools: session.tools,
        messages: session.messages,
        signal,
      });
      const usage = { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens };
      session.turns++;
      await this.log.info("llm.turn", `Turn ${session.turns}: ${reply.stopReason}, tokens ${usage.inputTokens} → ${usage.outputTokens}`, ctx(task));

      if (!["end_turn", "stop_sequence", "tool_use", "pause_turn"].includes(reply.stopReason ?? "")) {
        const details = reply.stopDetails ? ` (${reply.stopDetails})` : "";
        throw new FatalError(`The model stopped early: ${reply.stopReason}${details}`);
      }
      session.messages.push({ role: "assistant", content: reply.content });

      if (reply.stopReason === "pause_turn") {
        await this.queue.saveProgress(task, session, usage);
        continue;
      }
      if (reply.stopReason !== "tool_use") {
        const result = textOf(reply.content);
        if (!result) throw new FatalError("The model returned an empty answer");
        await this.queue.complete(task, result, session, usage);
        await this.log.info("task.completed", `Done: ${task.title}`, ctx(task));
        return;
      }

      const calls = toolUses(reply.content);
      const { children, rejected } = planSpawn(calls, {
        roles: this.roles,
        config,
        role,
        agent,
        spawnRounds: session.spawnRounds,
      });
      for (const r of rejected) await this.log.warn("tool.rejected", r.content as string, ctx(task));

      if (children.length > 0) {
        session.spawnRounds++;
        session.pendingResults = rejected;
        await this.queue.suspend(task, session, children, usage);
        await this.log.info(
          "task.suspended",
          `Paused, session saved. Sub-agents queued: ${children.map((c) => `${c.role} "${c.title}"`).join(", ")}`,
          ctx(task),
        );
        return;
      }
      session.messages.push({ role: "user", content: collectResults(calls, [], rejected) });
      await this.queue.saveProgress(task, session, usage);
    }
    throw new FatalError(`Turn limit exceeded: ${config.limits.maxTurns}`);
  }

  async #openSession(task: ClaimedTask, config: PoolConfig): Promise<Session> {
    const saved = await this.queue.loadSession(task.id);
    if (!saved) {
      const role = this.roles.get(task.role)!;
      const session = Object.assign(new Session(), {
        taskId: task.id,
        system: role.prompt,
        tools: buildTools(role, this.roles, config),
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
      const children = await this.queue.subTasks(task.id, calls.map((c) => c.id));
      saved.messages.push({ role: "user", content: collectResults(calls, children, saved.pendingResults) });
      saved.pendingResults = [];
      await this.queue.saveProgress(task, saved);
      const done = children.filter((c) => c.status === "completed").length;
      await this.log.info("task.resumed", `Session restored, results received: ${done} of ${children.length}`, ctx(task));
    } else {
      await this.log.info("task.resumed", `Session restored after an interruption, turn ${saved.turns}`, ctx(task));
    }
    return saved;
  }
}
