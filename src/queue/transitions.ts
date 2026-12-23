export type TaskStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";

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

export const ACTIVE_STATUSES: readonly TaskStatus[] = TRANSITIONS.cancel.from;
