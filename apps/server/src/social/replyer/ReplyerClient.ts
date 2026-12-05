import type {
  MaiPersonaProfile,
  ReplyerEndpointConfig,
  ReplyGuidanceLength,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { BufferedMessageRow } from "../heartflow/SocialBufferStore.ts";
import { renderReplyPrompt } from "../persona/MaiPromptRenderer.ts";
import { buildRetroInterleavedUserContent } from "./RetroVisualInterleaver.ts";

export class ReplyerGenerationError extends Schema.TaggedError<ReplyerGenerationError>()(
  "ReplyerGenerationError",
  {
    endpoint: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `[Replyer:${this.endpoint}] ${this.message}`;
  }
}

export interface GenerateReplyInput {
  readonly persona: MaiPersonaProfile;
  readonly promptFiles: ReadonlyMap<string, string>;
  readonly isGroup: boolean;
  readonly history: ReadonlyArray<BufferedMessageRow>;
  readonly targetSpeaker?: string | undefined;
  readonly targetContent?: string | undefined;
  readonly extraInfoBlock?: string | undefined;
  readonly expressionHabitsBlock?: string | undefined;
  readonly plannerReasoning?: string | undefined;
  readonly replyLength: ReplyGuidanceLength;
}

export interface GenerateReplyOutput {
  readonly text: string;
  readonly resolvedProfile: "mai_replier" | "standard";
  readonly usedFallback: boolean;
}

export interface ReplyerClientShape {
  readonly generateReply: (
    input: GenerateReplyInput,
  ) => Effect.Effect<GenerateReplyOutput, ReplyerGenerationError>;
}

export class ReplyerClient extends Context.Service<ReplyerClient, ReplyerClientShape>()(
  "t3/social/replyer/ReplyerClient",
) {}

const DIALOGUE_MARKER = "__T3_MAIBOT_DIALOGUE_SLOT__";

function formatNowLabel(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

function callSingleEndpoint(
  endpoint: ReplyerEndpointConfig,
  apiKey: string,
  input: GenerateReplyInput,
): Effect.Effect<{ readonly text: string; readonly resolvedProfile: "mai_replier" | "standard" }, ReplyerGenerationError> {
  return Effect.tryPromise({
    try: async () => {
      const rendered = renderReplyPrompt({
        persona: input.persona,
        isGroup: input.isGroup,
        modelId: endpoint.modelId,
        promptProfileOverride: endpoint.promptProfile,
        promptFiles: input.promptFiles,
        currentTimeLabel: formatNowLabel(),
        dialoguePlaceholder: DIALOGUE_MARKER,
        targetSpeaker: input.targetSpeaker,
        targetContent: input.targetContent,
        extraInfoBlock: input.extraInfoBlock,
        expressionHabitsBlock: input.expressionHabitsBlock,
        plannerReasoning: input.plannerReasoning,
        replyLength: input.replyLength,
      });

      const userContent = buildRetroInterleavedUserContent({
        userPromptTemplate: rendered.userPromptTemplate,
        dialoguePlaceholder: DIALOGUE_MARKER,
        history: input.history,
        botName: input.persona.botNickname,
      });

      const body: Record<string, unknown> = {
        model: endpoint.modelId,
        messages: [
          { role: "system", content: rendered.systemPrompt },
          { role: "user", content: userContent },
        ],
        temperature: endpoint.temperature,
        top_p: endpoint.topP,
        max_tokens: endpoint.maxTokens,
      };

      // Fine-tuned Mai Replier checkpoints (Qwen3.5-9B vLLM) require no-thinking + EOS stop IDs.
      if (rendered.resolvedProfile === "mai_replier") {
        body.repetition_penalty = endpoint.repetitionPenalty;
        body.chat_template_kwargs = { enable_thinking: false };
        body.stop_token_ids = [248046, 248044];
      }

      const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (apiKey.length > 0) {
        headers.authorization = `Bearer ${apiKey}`;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs);
      try {
        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          throw new Error(`HTTP ${response.status}: ${errText.slice(0, 300)}`);
        }
        const json = (await response.json()) as {
          choices?: ReadonlyArray<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content?.trim() ?? "";
        if (content.length === 0) {
          throw new Error("Replyer returned empty completion");
        }
        return {
          text: content,
          resolvedProfile: rendered.resolvedProfile,
        };
      } finally {
        clearTimeout(timer);
      }
    },
    catch: (cause) =>
      new ReplyerGenerationError({
        endpoint: endpoint.modelId,
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
}

export interface ReplyerClientOptions {
  readonly primary: ReplyerEndpointConfig;
  readonly primaryApiKey: string;
  readonly fallback?: ReplyerEndpointConfig | undefined;
  readonly fallbackApiKey?: string | undefined;
}

export function makeReplyerClient(options: ReplyerClientOptions): ReplyerClientShape {
  return {
    generateReply: Effect.fn("ReplyerClient.generateReply")(function* (input) {
      const primaryResult = yield* callSingleEndpoint(
        options.primary,
        options.primaryApiKey,
        input,
      ).pipe(
        Effect.map((res) => ({ ...res, usedFallback: false })),
        Effect.catch((primaryError) => {
          if (!options.fallback) {
            return Effect.fail(primaryError);
          }
          // Automatically re-renders prompt using fallback's profile (e.g., local mai_replier -> cloud standard).
          return callSingleEndpoint(
            options.fallback,
            options.fallbackApiKey ?? "",
            input,
          ).pipe(Effect.map((res) => ({ ...res, usedFallback: true })));
        }),
      );
      return primaryResult;
    }),
  };
}

export const layerReplyerClient = (options: ReplyerClientOptions) =>
  Layer.succeed(ReplyerClient, makeReplyerClient(options));
