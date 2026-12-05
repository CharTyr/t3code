import type { SocialPlatformKind, SocialTrustTier } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { parseJsonSafe } from "../jsonCodec.ts";
import { SocialSqlite } from "./SocialSqlite.ts";

export interface SocialPersonRecord {
  readonly personId: string;
  readonly canonicalName: string;
  readonly trustTier: SocialTrustTier;
  readonly rapportScore: number;
  readonly personaSummary: string;
  readonly traits: Record<string, string>;
  readonly updatedAt: number;
}

export interface PersonProfileServiceShape {
  readonly resolvePersonId: (platform: SocialPlatformKind, platformUserId: string) => string;
  readonly resolveTrustTier: (platformUserId: string) => SocialTrustTier;
  readonly upsertSeenPerson: (input: {
    readonly platform: SocialPlatformKind;
    readonly platformUserId: string;
    readonly displayName: string;
  }) => Effect.Effect<SocialPersonRecord>;
  readonly getPerson: (personId: string) => Effect.Effect<SocialPersonRecord | null>;
  readonly adjustRapport: (
    personId: string,
    delta: number,
    summaryAppend?: string,
  ) => Effect.Effect<void>;
}

export class PersonProfileService extends Context.Service<
  PersonProfileService,
  PersonProfileServiceShape
>()("t3/social/memory/PersonProfileService") {}

export interface PersonTrustConfig {
  readonly ownerPlatformUserIds: ReadonlyArray<string>;
  readonly trustedPlatformUserIds: ReadonlyArray<string>;
}

function parseTraits(raw: unknown): Record<string, string> {
  if (typeof raw !== "string") return {};
  const parsed = parseJsonSafe(raw);
  if (typeof parsed !== "object" || parsed === null) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export const makePersonProfileService = (
  trustConfig: PersonTrustConfig,
): Effect.Effect<PersonProfileServiceShape, never, SocialSqlite> =>
  Effect.gen(function* () {
    const { db } = yield* SocialSqlite;
    const ownerSet = new Set(trustConfig.ownerPlatformUserIds);
    const trustedSet = new Set(trustConfig.trustedPlatformUserIds);

    const resolvePersonId = (platform: SocialPlatformKind, platformUserId: string) =>
      `${platform}:${platformUserId}`;

    const resolveTrustTier = (platformUserId: string): SocialTrustTier => {
      if (ownerSet.has(platformUserId)) return "owner";
      if (trustedSet.has(platformUserId)) return "trusted_member";
      return "untrusted_member";
    };

    const readRow = (personId: string): SocialPersonRecord | null => {
      const row = db
        .prepare(
          `SELECT person_id, canonical_name, trust_tier, rapport_score, persona_summary, traits_json, updated_at
           FROM social_persons WHERE person_id = ?`,
        )
        .get(personId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const tier =
        row.trust_tier === "owner" || row.trust_tier === "trusted_member"
          ? row.trust_tier
          : "untrusted_member";
      return {
        personId: String(row.person_id),
        canonicalName: String(row.canonical_name),
        trustTier: tier,
        rapportScore: Number(row.rapport_score ?? 0),
        personaSummary: String(row.persona_summary ?? ""),
        traits: parseTraits(row.traits_json),
        updatedAt: Number(row.updated_at ?? 0),
      };
    };

    return {
      resolvePersonId,
      resolveTrustTier,

      upsertSeenPerson: Effect.fn("PersonProfileService.upsertSeenPerson")(function* (input) {
        const personId = resolvePersonId(input.platform, input.platformUserId);
        const trustTier = resolveTrustTier(input.platformUserId);
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.sync(() => {
          db.prepare(
            `INSERT INTO social_persons (person_id, canonical_name, trust_tier, rapport_score, persona_summary, traits_json, updated_at)
             VALUES (?, ?, ?, 0.0, '', '{}', ?)
             ON CONFLICT(person_id) DO UPDATE SET
               canonical_name = excluded.canonical_name,
               trust_tier = excluded.trust_tier,
               updated_at = excluded.updated_at`,
          ).run(personId, input.displayName, trustTier, now);
          return (
            readRow(personId) ?? {
              personId,
              canonicalName: input.displayName,
              trustTier,
              rapportScore: 0,
              personaSummary: "",
              traits: {},
              updatedAt: now,
            }
          );
        });
      }),

      getPerson: Effect.fn("PersonProfileService.getPerson")((personId) =>
        Effect.sync(() => readRow(personId)),
      ),

      adjustRapport: Effect.fn("PersonProfileService.adjustRapport")(function* (
        personId,
        delta,
        summaryAppend,
      ) {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sync(() => {
          const existing = readRow(personId);
          if (!existing) return;
          const nextScore = Math.max(-1, Math.min(1, existing.rapportScore + delta));
          const nextSummary =
            summaryAppend && summaryAppend.trim().length > 0
              ? [existing.personaSummary, summaryAppend.trim()]
                  .filter((s) => s.length > 0)
                  .join("；")
                  .slice(-600)
              : existing.personaSummary;
          db.prepare(
            `UPDATE social_persons SET rapport_score = ?, persona_summary = ?, updated_at = ? WHERE person_id = ?`,
          ).run(nextScore, nextSummary, now, personId);
        });
      }),
    };
  });

export const layerPersonProfileService = (trustConfig: PersonTrustConfig) =>
  Layer.effect(PersonProfileService, makePersonProfileService(trustConfig));
