import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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

/**
 * Zero-overhead stub services provided when `<stateDir>/maibot/config.toml` is absent or disabled,
 * keeping standard T3 Code & T3 Connect servers and tests 100% unaffected.
 */
export const layerDisabledMaiBotServices = Layer.mergeAll(
  Layer.succeed(SocialReplyBridge, {
    registerActiveTrigger: () => {},
    submitReplyPacket: () =>
      Effect.succeed({
        delivered: false,
        summary: "MaiBot social runtime is not enabled in <stateDir>/maibot/config.toml.",
      }),
  }),
  Layer.succeed(SocialMemoryService, {
    recordEpisode: () => Effect.succeed("disabled"),
    recallEpisodes: () => Effect.succeed([]),
    upsertJargon: () => Effect.void,
    matchJargonsInText: () => Effect.succeed([]),
    pickEmojiByTags: () => Effect.succeed(null),
  }),
  Layer.succeed(PersonProfileService, {
    resolvePersonId: (platform, userId) => `${platform}:${userId}`,
    resolveTrustTier: () => "untrusted_member",
    upsertSeenPerson: ({ platform, platformUserId, displayName }) =>
      Effect.succeed({
        personId: `${platform}:${platformUserId}`,
        canonicalName: displayName,
        trustTier: "untrusted_member",
        rapportScore: 0,
        personaSummary: "",
        traits: {},
        updatedAt: Date.now(),
      }),
    getPerson: () => Effect.succeed(null),
    adjustRapport: () => Effect.void,
  }),
);

function makeDefaultPlannerDispatch(): PlannerDispatchAdapter {
  const runningSessions = new Set<string>();
  return {
    isPlannerRunning: (sessionKey) => Effect.sync(() => runningSessions.has(sessionKey)),
    dispatchTask: (input) =>
      Effect.gen(function* () {
        runningSessions.add(input.sessionKey);
        yield* Effect.logInfo("T3-MaiBot slow-lane task queued for OrchestratorV2", {
          sessionKey: input.sessionKey,
          existingThreadId: input.existingThreadId,
          runtimeMode: input.runtimeMode,
          allowPeerLink: input.allowPeerLink,
        });
        return input.existingThreadId ?? `maibot_${input.sessionKey}`;
      }),
    steerOrInterrupt: (sessionKey, note) =>
      Effect.gen(function* () {
        runningSessions.delete(sessionKey);
        yield* Effect.logInfo("T3-MaiBot slow-lane steer/interrupt received", {
          sessionKey,
          note: note.slice(0, 120),
        });
      }),
  };
}

/**
 * Top-level server layer mounted in `apps/server/src/server.ts`.
 * Automatically activates when `<stateDir>/maibot/config.toml` has `enabled = true`.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig.ServerConfig;
    const runtimeConfig = loadMaiBotRuntimeConfigFile(serverConfig.stateDir);
    if (!runtimeConfig) {
      return layerDisabledMaiBotServices;
    }

    const decisionApiKey =
      runtimeConfig.decisionGate.provider === "gemini-decision"
        ? (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "")
        : (process.env.TYPESAFE_API_KEY ?? process.env.OPENROUTER_API_KEY ?? "");

    const primaryReplyerApiKey = process.env.T3_MAIBOT_REPLYER_API_KEY ?? "";
    const fallbackReplyerApiKey =
      process.env.T3_MAIBOT_FALLBACK_REPLYER_API_KEY ?? process.env.GEMINI_API_KEY ?? "";

    const runtimeLayer = makeMaiBotRuntimeLayer({
      stateDir: serverConfig.stateDir,
      config: runtimeConfig,
      decisionApiKey,
      primaryReplyerApiKey,
      fallbackReplyerApiKey,
      plannerDispatch: makeDefaultPlannerDispatch(),
    });

    const distillerScheduleLayer = Layer.scopedDiscard(
      Effect.gen(function* () {
        const distiller = yield* IdleMemoryDistiller;
        const fiber = yield* Effect.forkDaemon(
          distiller.runDistillationPass().pipe(
            Effect.catch(() => Effect.void),
            Effect.repeat(Schedule.spaced(Duration.minutes(15))),
          ),
        );
        yield* Effect.addFinalizer(() => Fiber.interrupt(fiber));
      }),
    ).pipe(Layer.provide(runtimeLayer));

    return Layer.mergeAll(runtimeLayer, distillerScheduleLayer);
  }),
);
