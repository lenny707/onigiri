/** waiting: сессия сохранена, агент освобождён, задача ждёт суб-агентов. */
export type TaskStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";

/**
 * Все разрешённые переходы статуса задачи. Других нет: очередь меняет статус
 * только по этой таблице, а тест инвариантов проверяет это триггером в базе.
 */
export const TRANSITIONS = {
  claim: { from: ["queued"], to: "running" },
  suspend: { from: ["running"], to: "waiting" },
  resume: { from: ["waiting"], to: "queued" },
  retry: { from: ["running"], to: "queued" },
  release: { from: ["running"], to: "queued" },
  complete: { from: ["running"], to: "completed" },
  fail: { from: ["running"], to: "failed" },
  cancel: { from: ["queued", "running", "waiting"], to: "cancelled" },
} as const satisfies Record<string, { from: readonly TaskStatus[]; to: TaskStatus }>;

export type Transition = keyof typeof TRANSITIONS;

/** Незаконченные задачи — те, которые ещё можно отменить. */
export const ACTIVE_STATUSES: readonly TaskStatus[] = TRANSITIONS.cancel.from;
