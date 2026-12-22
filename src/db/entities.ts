import "reflect-metadata";
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn } from "typeorm";
import type { Relation } from "typeorm";
import type { Message, ToolDef, ToolResult } from "../llm/types.ts";
import type { TaskStatus } from "../transitions.ts";

export type RunStatus = "running" | "completed" | "failed" | "cancelled";

/** Один запуск пайплайна: задание пользователя и итоговый вывод оркестратора. */
@Entity("runs")
export class Run {
  @PrimaryGeneratedColumn("uuid") id: string;
  @Column("text") prompt: string;
  @Column("text", { default: "running" }) status: RunStatus;
  @Column("text", { nullable: true }) output: string | null;
  @Column("text", { nullable: true }) error: string | null;
  @Column("timestamptz", { name: "created_at", default: () => "now()" }) createdAt: Date;
  @Column("timestamptz", { name: "finished_at", nullable: true }) finishedAt: Date | null;
}

/** Задача в очереди. И оркестратор, и суб-агенты запускаются только так. */
@Entity("tasks")
@Index("tasks_queue_idx", ["model", "priority", "queuedAt"], { where: "status = 'queued'" })
export class Task {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Index("tasks_run_idx")
  @Column("uuid", { name: "run_id" }) runId: string;
  @ManyToOne(() => Run, { onDelete: "CASCADE", nullable: false })
  @JoinColumn({ name: "run_id", foreignKeyConstraintName: "tasks_run_fk" }) run?: Relation<Run>;

  @Index("tasks_parent_idx")
  @Column("uuid", { name: "parent_id", nullable: true }) parentId: string | null;
  @ManyToOne(() => Task, { onDelete: "CASCADE", nullable: true })
  @JoinColumn({ name: "parent_id", foreignKeyConstraintName: "tasks_parent_fk" }) parent?: Relation<Task> | null;

  /** Вызов spawn_agents, который создал задачу, и её место в этом вызове. */
  @Column("text", { name: "tool_use_id", nullable: true }) toolUseId: string | null;
  @Column("integer", { default: 0 }) position: number;

  @Column("text") role: string;
  @Column("text") model: string;
  @Column("text") title: string;
  @Column("text") prompt: string;
  @Column("text", { default: "queued" }) status: TaskStatus;
  @Column("text", { nullable: true }) result: string | null;
  @Column("text", { nullable: true }) error: string | null;

  @Column("integer", { default: 0 }) priority: number;
  @Column("integer", { default: 0 }) attempts: number;
  @Column("timestamptz", { name: "queued_at", default: () => "now()" }) queuedAt: Date;
  @Column("timestamptz", { name: "available_at", default: () => "now()" }) availableAt: Date;

  @Column("text", { name: "agent_id", nullable: true }) agentId: string | null;
  /** Новый на каждый захват: агент, потерявший задачу, не сможет в неё писать. */
  @Column("uuid", { name: "lock_token", nullable: true }) lockToken: string | null;
  @Column("timestamptz", { name: "heartbeat_at", nullable: true }) heartbeatAt: Date | null;

  @Column("integer", { name: "input_tokens", default: 0 }) inputTokens: number;
  @Column("integer", { name: "output_tokens", default: 0 }) outputTokens: number;
  @Column("timestamptz", { name: "created_at", default: () => "now()" }) createdAt: Date;
  @Column("timestamptz", { name: "started_at", nullable: true }) startedAt: Date | null;
  @Column("timestamptz", { name: "finished_at", nullable: true }) finishedAt: Date | null;
}

/**
 * Сессия агента: всё, что нужно, чтобы продолжить диалог с того же места.
 * Промпт и инструменты — снимок на момент старта: правка роли или конфига
 * не должна менять уже начатый диалог (API проверяет неизменность истории).
 * Тип json, а не jsonb: jsonb переставляет ключи объектов.
 */
@Entity("sessions")
export class Session {
  @PrimaryColumn("uuid", { name: "task_id" }) taskId: string;
  @ManyToOne(() => Task, { onDelete: "CASCADE", nullable: false })
  @JoinColumn({ name: "task_id", foreignKeyConstraintName: "sessions_task_fk" }) task?: Relation<Task>;
  @Column("text") system: string;
  @Column("json") tools: ToolDef[];
  @Column("json") messages: Message[];
  /** Ответы на вызовы, отклонённые до паузы; уйдут модели вместе с результатами агентов. */
  @Column("json", { name: "pending_results" }) pendingResults: ToolResult[];
  @Column("integer", { default: 0 }) turns: number;
  @Column("integer", { name: "spawn_rounds", default: 0 }) spawnRounds: number;
  @Column("timestamptz", { name: "updated_at", default: () => "now()" }) updatedAt: Date;
}

/** Слот пула. */
@Entity("agents")
export class Agent {
  @PrimaryColumn("text") id: string;
  @Column("text") instance: string;
  @Column("text") model: string;
  @Column("text") provider: string;
  @Column("uuid", { name: "task_id", nullable: true }) taskId: string | null;
  @Column("timestamptz", { name: "busy_since", nullable: true }) busySince: Date | null;
  @Column("timestamptz", { name: "last_seen_at", default: () => "now()" }) lastSeenAt: Date;
}

export type LogLevel = "info" | "warn" | "error";

@Entity("logs")
@Index("logs_run_idx", ["runId", "id"])
export class Log {
  @PrimaryGeneratedColumn("identity", { type: "bigint" }) id: string;
  @Column("timestamptz", { default: () => "now()" }) ts: Date;
  @Column("text") level: LogLevel;
  @Column("text") event: string;
  @Column("text") message: string;
  @Column("uuid", { name: "run_id", nullable: true }) runId: string | null;
  @Column("uuid", { name: "task_id", nullable: true }) taskId: string | null;
  @Column("text", { name: "agent_id", nullable: true }) agentId: string | null;
}
