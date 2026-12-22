import Anthropic from "@anthropic-ai/sdk";
import { FatalError, type Completion, type CompletionRequest, type LlmProvider } from "./types.ts";

export class AnthropicProvider implements LlmProvider {
  #client: Anthropic | undefined;

  async complete(req: CompletionRequest): Promise<Completion> {
    // Пустая строка из .env не должна перекрывать вход через `ant auth login`.
    if (process.env.ANTHROPIC_API_KEY === "") delete process.env.ANTHROPIC_API_KEY;
    this.#client ??= new Anthropic();
    try {
      const message = await this.#client.beta.messages
        .stream(
          {
            model: req.agent.model,
            max_tokens: req.maxTokens,
            thinking: { type: "adaptive" },
            cache_control: { type: "ephemeral" },
            system: req.system,
            messages: req.messages,
            ...(req.tools.length > 0 && { tools: req.tools }),
            ...(req.agent.effort && { output_config: { effort: req.agent.effort } }),
            ...(req.agent.fallbacks && {
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default" as const,
            }),
          },
          { signal: req.signal },
        )
        .finalMessage();
      const { usage } = message;
      return {
        content: message.content,
        stopReason: message.stop_reason,
        stopDetails: message.stop_details?.category ?? undefined,
        inputTokens:
          usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
      };
    } catch (err) {
      // 429, 5xx и обрывы связи повторит очередь; остальные 4xx повторять бессмысленно.
      if (err instanceof Anthropic.APIError && err.status && err.status >= 400 && err.status < 500) {
        if (![408, 409, 429].includes(err.status)) throw new FatalError(err.message, { cause: err });
      }
      // Для отсутствующих учётных данных у SDK нет отдельного класса ошибки.
      if (err instanceof Error && err.message.startsWith("Could not resolve authentication method")) {
        throw new FatalError("Нет доступа к API Anthropic: выполните `ant auth login` или задайте ANTHROPIC_API_KEY в .env", { cause: err });
      }
      throw err;
    }
  }
}
