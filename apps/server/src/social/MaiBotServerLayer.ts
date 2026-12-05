import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as ServerConfig from "../config.ts";
import type { PlannerDispatchAdapter } from "./heartflow/HeartFlowCoordinator.ts";
import { SocialReplyBridge } from "./heartflow/SocialReplyBridge.ts";
import {
  loadMaiBotRuntimeConfigFile,
  makeMaiBotRuntimeLayer,
} from "./MaiBotRuntime.ts";
import { IdleMemoryDistiller } from "./memory/IdleMemoryDistiller.ts";
import { PersonProfileService } from "./memory/PersonProfileService.ts";
import { SocialMemoryService } from "./memory/SocialMemoryService.ts";

export const layerDisabledMaiBotServices = Layer.mergeAll(
  Layer.succeed(SocialReplyBridge, {
    registerActiveTrigger: () => {},
    submitReplyPacket: Effect.fn("SocialReplyBridge.disabledSubmit")(() =>
      Effect.succeed({
        delivered: false,
        summary: "MaiBot social runtime is not enabled in <stateDir>/maibot/config.toml.",
      }),
    ),
  }),
  Layer.succeed(SocialMemoryService, {
    recordEpisode: Effect.fn("SocialMemoryService.disabledRecord")(() =>
      Effect.succeed("disabled"),
    ),
    recallEpisodes: Effect.fn("SocialMemoryService.disabledRecall")(() => Effect.succeed([])),
    upsertJargon: Effect.fn("SocialMemoryService.disabledUpsertJargon")(() => Effect.void),
    matchJargonsInText: Effect.fn("SocialMemoryService.disabledMatchJargon")(() =>
      Effect.succeed([]),
    ),
    pickEmojiByTags: Effect.fn("SocialMemoryService.disabledPickEmoji")(() => Effect.succeed(null)),
  }),
  Layer.succeed(PersonProfileService, {
    resolvePersonId: (platform, userId) => `${platform}:${userId}`,
    resolveTrustTier: () => "untrusted_member",
    upsertSeenPerson: Effect.fn("PersonProfileService.disabledUpsert")(
      ({ platform, platformUserId, displayName }) =>
        Effect.succeed({
          personId: `${platform}:${platformUserId}`,
          canonicalName: displayName,
          trustTier: "untrusted_member" as const,
          rapportScore: 0,
          personaSummary: "",
          traits: {},
          updatedAt: 0,
        }),
    ),
    getPerson: Effect.fn("PersonProfileService.disabledGet")(() => Effect.succeed(null)),
    adjustRapport: Effect.fn("PersonProfileService.disabledAdjustRapport")(() => Effect.void),
  }),
);

function makeDefaultPlannerDispatch(): PlannerDispatchAdapter {
  const runningSessions = new Set<string>();
  return {
    isPlannerRunning: (sessionKey) => Effect.sync(() => runningSessions.has(sessionKey)),
    dispatchTask: Effect.fn("MaiBotPlannerDispatch.dispatchTask")(function* (input) {
      runningSessions.add(input.sessionKey);
      yield* Effect.logInfo("T3-MaiBot slow-lane task queued for OrchestratorV2", {
        sessionKey: input.sessionKey,
        existingThreadId: input.existingThreadId,
        runtimeMode: input.runtimeMode,
        allowPeerLink: input.allowPeerLink,
      });
      return input.existingThreadId ?? `maibot_${input.sessionKey}`;
    }),
    steerOrInterrupt: Effect.fn("MaiBotPlannerDispatch.steerOrInterrupt")(function* (
      sessionKey,
      note,
    ) {
      runningSessions.delete(sessionKey);
      yield* Effect.logInfo("T3-MaiBot slow-lane steer/interrupt received", {
        sessionKey,
        note: note.slice(0, 120),
      });
    }),
  };
}

const readOptionalEnv = (name: string) =>
  Config.String(name).pipe(Config.withDefault(""), Effect.orElseSucceed(() => ""));

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig.ServerConfig;
    const runtimeConfig = yield* loadMaiBotRuntimeConfigFile(serverConfig.stateDir);
    if (!runtimeConfig) {
      return layerDisabledMaiBotServices;
    }

    const geminiKey = yield* readOptionalEnv("GEMINI_API_KEY");
    const googleKey = yield* readOptionalEnv("GOOGLE_API_KEY");
    const typesafeKey = yield* readOptionalEnv("TYPESAFE_API_KEY");
    const openRouterKey = yield* readOptionalEnv("OPENROUTER_API_KEY");
    const primaryReplyerApiKey = yield* readOptionalEnv("T3_MAIBOT_REPLYER_API_KEY");
    const fallbackKeyEnv = yield* readOptionalEnv("T3_MAIBOT_FALLBACK_REPLYER_API_KEY");

    const decisionApiKey =
      runtimeConfig.decisionGate.provider === "gemini-decision"
        ? geminiKey || googleKey
        : typesafeKey || openRouterKey;
    const fallbackReplyerApiKey = fallbackKeyEnv || geminiKey;

    const runtimeLayer = makeMaiBotRuntimeLayer({
      stateDir: serverConfig.stateDir,
      config: runtimeConfig,
      decisionApiKey,
      primaryReplyerApiKey,
      fallbackReplyerApiKey,
      plannerDispatch: makeDefaultPlannerDispatch(),
    });

    const distillerScheduleLayer = Layer.effectDiscard(
      Effect.gen(function* () {
        const distiller = yield* IdleMemoryDistiller;
        yield* distiller.runDistillationPass().pipe(
          Effect.repeat(Schedule.spaced(Duration.minutes(15))),
          Effect.forkScoped,
        );
      }),
    ).pipe(Layer.provide(runtimeLayer));

    return Layer.mergeAll(runtimeLayer, distillerScheduleLayer);
  }),
);
