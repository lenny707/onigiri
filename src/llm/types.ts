import type Anthropic from "@anthropic-ai/sdk";
import type { PoolEntry } from "../config.ts";

/** Внутренний формат диалога — формат Messages API. Другой провайдер конвертирует его у себя. */
export type Message = Anthropic.Beta.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.BetaContentBlock;
export type ToolUse = Anthropic.Beta.BetaToolUseBlock;
export type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
export type ToolDef = Anthropic.Beta.BetaToolUnion;

export interface CompletionRequest {
  agent: PoolEntry;
  maxTokens: number;
  system: string;
  tools: ToolDef[];
  messages: Message[];
  signal: AbortSignal;
}

export interface Completion {
  content: ContentBlock[];
  stopReason: string | null;
  stopDetails?: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  complete(request: CompletionRequest): Promise<Completion>;
}

/** Ошибка, которую повтор не исправит. */
export class FatalError extends Error {}
