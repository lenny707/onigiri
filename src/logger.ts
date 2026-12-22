import type { DataSource } from "typeorm";
import { Log, type LogLevel } from "./db/entities.ts";

export interface LogContext {
  runId?: string | null;
  taskId?: string | null;
  agentId?: string | null;
}

/** Пишет операции в таблицу logs и в консоль. Сбой записи лога не должен ронять работу. */
export class Logger {
  constructor(private db: DataSource, private quiet = false) {}

  async write(level: LogLevel, event: string, message: string, ctx: LogContext = {}): Promise<void> {
    if (!this.quiet) console.log(`${new Date().toISOString()} ${level.padEnd(5)} ${event.padEnd(16)} ${ctx.agentId ?? "-"} ${message}`);
    try {
      await this.db.getRepository(Log).insert({ level, event, message: clean(message), ...ctx });
    } catch (err) {
      console.error("Не удалось записать лог:", errorText(err));
    }
  }
  info = (event: string, message: string, ctx?: LogContext) => this.write("info", event, message, ctx);
  warn = (event: string, message: string, ctx?: LogContext) => this.write("warn", event, message, ctx);
  error = (event: string, message: string, ctx?: LogContext) => this.write("error", event, message, ctx);
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message || err.name : String(err));

/** Тип text в Postgres не принимает нулевой байт. */
export const clean = (text: string) => text.replaceAll("\0", "");
