import type {
  MaiPersonaProfile,
  ReplyerEndpointConfig,
  ReplyGuidanceLength,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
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

function formatDateTimeLabel(dt: DateTime.Utc): string {
  const parts = DateTime.toPartsUtc(dt);
  const y = parts.year;
  const m = String(parts.month).padStart(2, "0");
  const d = String(parts.day).padStart(2, "0");
  const hh = String(parts.hour).padStart(2, "0");
  const mm = String(parts.minute).padStart(2, "0");
  const ss = String(parts.second).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export interface ReplyerClientOptions {
  readonly primary: ReplyerEndpointConfig;
  readonly primaryApiKey: string;
  readonly fallback?: ReplyerEndpointConfig | undefined;
  readonly fallbackApiKey?: string | undefined;
}

export const makeReplyerClient = (
  options: ReplyerClientOptions,
): Effect.Effect<ReplyerClientShape, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;

    const callSingleEndpoint = (
      endpoint: ReplyerEndpointConfig,
      apiKey: string,
      input: GenerateReplyInput,
    ): Effect.Effect<
      { readonly text: string; readonly resolvedProfile: "mai_replier" | "standard" },
      ReplyerGenerationError
    > =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const randomValue = yield* Random.next;
        const rendered = renderReplyPrompt({
          persona: input.persona,
          isGroup: input.isGroup,
          modelId: endpoint.modelId,
          promptProfileOverride: endpoint.promptProfile,
          promptFiles: input.promptFiles,
          currentTimeLabel: formatDateTimeLabel(now),
          dialoguePlaceholder: DIALOGUE_MARKER,
          targetSpeaker: input.targetSpeaker,
          targetContent: input.targetContent,
          extraInfoBlock: input.extraInfoBlock,
          expressionHabitsBlock: input.expressionHabitsBlock,
          plannerReasoning: input.plannerReasoning,
          replyLength: input.replyLength,
          randomValue,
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

        if (rendered.resolvedProfile === "mai_replier") {
          body.repetition_penalty = endpoint.repetitionPenalty;
          body.chat_template_kwargs = { enable_thinking: false };
          body.stop_token_ids = [248046, 248044];
        }

        const url = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`;
        let req = HttpClientRequest.post(url);
        if (apiKey.length > 0) {
          req = HttpClientRequest.bearerToken(req, apiKey);
        }
        const prepared = yield* HttpClientRequest.bodyJson(req, body).pipe(
          Effect.mapError(
            (cause) =>
              new ReplyerGenerationError({
                endpoint: endpoint.modelId,
                message: "Failed to encode Replyer request payload",
                cause,
              }),
          ),
        );

        const response = yield* httpClient.execute(prepared).pipe(
          Effect.timeout(Duration.millis(endpoint.timeoutMs)),
          Effect.mapError(
            (cause) =>
              new ReplyerGenerationError({
                endpoint: endpoint.modelId,
                message: String(cause),
                cause,
              }),
          ),
        );

        const json = (yield* response.json.pipe(
          Effect.mapError(
            (cause) =>
              new ReplyerGenerationError({
                endpoint: endpoint.modelId,
                message: `HTTP ${response.status} decode failed`,
                cause,
              }),
          ),
        )) as {
          choices?: ReadonlyArray<{ message?: { content?: string } }>;
        };

        const content = json.choices?.[0]?.message?.content?.trim() ?? "";
        if (content.length === 0) {
          return yield* new ReplyerGenerationError({
            endpoint: endpoint.modelId,
            message: "Replyer returned empty completion",
          });
        }
        return {
          text: content,
          resolvedProfile: rendered.resolvedProfile,
        };
      });

    return {
      generateReply: Effect.fn("ReplyerClient.generateReply")(function* (input) {
        return yield* callSingleEndpoint(options.primary, options.primaryApiKey, input).pipe(
          Effect.map((res) => ({ ...res, usedFallback: false })),
          Effect.catch((primaryError) => {
            if (!options.fallback) {
              return Effect.fail(primaryError);
            }
            return callSingleEndpoint(
              options.fallback,
              options.fallbackApiKey ?? "",
              input,
            ).pipe(Effect.map((res) => ({ ...res, usedFallback: true })));
          }),
        );
      }),
    };
  });

export const layerReplyerClient = (options: ReplyerClientOptions) =>
  Layer.effect(ReplyerClient, makeReplyerClient(options));
