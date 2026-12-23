import { z } from "zod";

export const Id = z.object({ id: z.uuid() });

export const TASK_SUMMARY = {
  id: true, runId: true, parentId: true, role: true, model: true, title: true, status: true, error: true,
  attempts: true, agentId: true, position: true, inputTokens: true, outputTokens: true,
  createdAt: true, queuedAt: true, startedAt: true, finishedAt: true,
} as const;
