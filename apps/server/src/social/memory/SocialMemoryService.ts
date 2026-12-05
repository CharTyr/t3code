import * as Clock from "effect/Clock";
import * as Random from "effect/Random";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { parseJsonSafe, stringifyJsonSafe } from "../jsonCodec.ts";
import { SocialSqlite } from "./SocialSqlite.ts";

export interface SocialEpisodeHit {
  readonly episodeId: string;
  readonly sessionKey: string;
  readonly summaryText: string;
  readonly occurredAt: number;
  readonly score: number;
}

export interface SocialJargonEntry {
  readonly jargonId: string;
  readonly scopeSessionKey: string;
  readonly term: string;
  readonly meaning: string;
  readonly usageExample: string;
  readonly confidence: number;
}

export interface SocialEmojiAsset {
  readonly emojiId: string;
  readonly localPath: string;
  readonly emotionTags: ReadonlyArray<string>;
  readonly description: string;
}

export interface SocialMemoryServiceShape {
  readonly recordEpisode: (input: {
    readonly sessionKey: string;
    readonly involvedPersonIds: ReadonlyArray<string>;
    readonly summaryText: string;
    readonly embedding?: ReadonlyArray<number> | undefined;
    readonly occurredAt?: number | undefined;
  }) => Effect.Effect<string>;
  readonly recallEpisodes: (input: {
    readonly query: string;
    readonly sessionKey?: string | undefined;
    readonly queryEmbedding?: ReadonlyArray<number> | undefined;
    readonly limit?: number | undefined;
  }) => Effect.Effect<ReadonlyArray<SocialEpisodeHit>>;
  readonly upsertJargon: (input: {
    readonly scopeSessionKey: string;
    readonly term: string;
    readonly meaning: string;
    readonly usageExample?: string | undefined;
    readonly confidence?: number | undefined;
  }) => Effect.Effect<void>;
  readonly matchJargonsInText: (
    sessionKey: string,
    text: string,
  ) => Effect.Effect<ReadonlyArray<SocialJargonEntry>>;
  readonly pickEmojiByTags: (
    tags: ReadonlyArray<string>,
  ) => Effect.Effect<SocialEmojiAsset | null>;
}

export class SocialMemoryService extends Context.Service<
  SocialMemoryService,
  SocialMemoryServiceShape
>()("t3/social/memory/SocialMemoryService") {}

function cosineSimilarity(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    magA += a[i]! * a[i]!;
    magB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}

function sanitizeFtsQuery(raw: string): string {
  return raw
    .replace(/["'`*^():{}[\]\\]/g, " ")
    .trim()
    .slice(0, 120);
}

export const makeSocialMemoryService: Effect.Effect<SocialMemoryServiceShape, never, SocialSqlite> =
  Effect.gen(function* () {
    const { db, hasFts5 } = yield* SocialSqlite;

    return {
      recordEpisode: Effect.fn("SocialMemoryService.recordEpisode")(function* (input) {
        const now = yield* Clock.currentTimeMillis;
        const randA = yield* Random.nextInt;
        const randB = yield* Random.nextInt;
        return yield* Effect.sync(() => {
          const episodeId = `ep_${now.toString(36)}_${Math.abs(randA).toString(36)}_${Math.abs(randB).toString(36)}`;
          const occurredAt = input.occurredAt ?? now;
          db.prepare(
            `INSERT INTO social_episodes (episode_id, session_key, involved_person_ids_json, summary_text, embedding_json, occurred_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            episodeId,
            input.sessionKey,
            stringifyJsonSafe(input.involvedPersonIds),
            input.summaryText,
            input.embedding ? stringifyJsonSafe(input.embedding) : null,
            occurredAt,
          );
          if (hasFts5) {
            db.prepare(
              `INSERT INTO social_episodes_fts (episode_id, summary_text) VALUES (?, ?)`,
            ).run(episodeId, input.summaryText);
          }
          return episodeId;
        });
      }),

      recallEpisodes: Effect.fn("SocialMemoryService.recallEpisodes")((input) =>
        Effect.sync(() => {
          const limit = Math.max(1, Math.min(20, input.limit ?? 5));
          const hits = new Map<string, SocialEpisodeHit>();
          const cleanQuery = sanitizeFtsQuery(input.query);

          if (cleanQuery.length >= 2) {
            let usedFts = false;
            if (hasFts5) {
              try {
                const ftsRows = db
                  .prepare(
                    `SELECT e.episode_id, e.session_key, e.summary_text, e.occurred_at, bm25(social_episodes_fts) AS rank
                     FROM social_episodes_fts f
                     JOIN social_episodes e ON e.episode_id = f.episode_id
                     WHERE social_episodes_fts MATCH ?
                     ORDER BY rank ASC
                     LIMIT ?`,
                  )
                  .all(`"${cleanQuery}"`, limit * 2) as Array<Record<string, unknown>>;

                for (const row of ftsRows) {
                  const sessionKey = String(row.session_key);
                  if (input.sessionKey && sessionKey !== input.sessionKey) continue;
                  const episodeId = String(row.episode_id);
                  const rank = Number(row.rank ?? 0);
                  hits.set(episodeId, {
                    episodeId,
                    sessionKey,
                    summaryText: String(row.summary_text),
                    occurredAt: Number(row.occurred_at),
                    score: 1 / (1 + Math.abs(rank)),
                  });
                }
                usedFts = hits.size > 0;
              } catch {
                usedFts = false;
              }
            }

            if (!usedFts) {
              const likeRows = db
                .prepare(
                  `SELECT episode_id, session_key, summary_text, occurred_at
                   FROM social_episodes
                   WHERE summary_text LIKE ?
                   ORDER BY occurred_at DESC
                   LIMIT ?`,
                )
                .all(`%${cleanQuery}%`, limit * 2) as Array<Record<string, unknown>>;
              for (const row of likeRows) {
                const sessionKey = String(row.session_key);
                if (input.sessionKey && sessionKey !== input.sessionKey) continue;
                const episodeId = String(row.episode_id);
                hits.set(episodeId, {
                  episodeId,
                  sessionKey,
                  summaryText: String(row.summary_text),
                  occurredAt: Number(row.occurred_at),
                  score: 0.65,
                });
              }
            }
          }

          if (input.queryEmbedding && input.queryEmbedding.length > 0) {
            const vecRows = db
              .prepare(
                `SELECT episode_id, session_key, summary_text, embedding_json, occurred_at
                 FROM social_episodes
                 WHERE embedding_json IS NOT NULL
                 ORDER BY occurred_at DESC
                 LIMIT 200`,
              )
              .all() as Array<Record<string, unknown>>;
            for (const row of vecRows) {
              const sessionKey = String(row.session_key);
              if (input.sessionKey && sessionKey !== input.sessionKey) continue;
              const parsed = parseJsonSafe(String(row.embedding_json));
              if (!Array.isArray(parsed)) continue;
              const emb = parsed.filter((n): n is number => typeof n === "number");
              const sim = cosineSimilarity(input.queryEmbedding, emb);
              if (sim < 0.35) continue;
              const episodeId = String(row.episode_id);
              const prev = hits.get(episodeId);
              hits.set(episodeId, {
                episodeId,
                sessionKey,
                summaryText: String(row.summary_text),
                occurredAt: Number(row.occurred_at),
                score: Math.max(prev?.score ?? 0, sim),
              });
            }
          }

          return [...hits.values()].toSorted((a, b) => b.score - a.score).slice(0, limit);
        }),
      ),

      upsertJargon: Effect.fn("SocialMemoryService.upsertJargon")(function* (input) {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sync(() => {
          const jargonId = `${input.scopeSessionKey}::${input.term.trim()}`;
          db.prepare(
            `INSERT INTO social_jargons (jargon_id, scope_session_key, term, meaning, usage_example, confidence, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(jargon_id) DO UPDATE SET
               meaning = excluded.meaning,
               usage_example = excluded.usage_example,
               confidence = excluded.confidence,
               updated_at = excluded.updated_at`,
          ).run(
            jargonId,
            input.scopeSessionKey,
            input.term.trim(),
            input.meaning.trim(),
            input.usageExample?.trim() ?? "",
            input.confidence ?? 0.7,
            now,
          );
        });
      }),

      matchJargonsInText: Effect.fn("SocialMemoryService.matchJargonsInText")(
        (sessionKey, text) =>
          Effect.sync(() => {
            if (text.trim().length === 0) return [];
            const rows = db
              .prepare(
                `SELECT jargon_id, scope_session_key, term, meaning, usage_example, confidence
                 FROM social_jargons
                 WHERE scope_session_key = ? OR scope_session_key = 'global'`,
              )
              .all(sessionKey) as Array<Record<string, unknown>>;
            const lower = text.toLowerCase();
            return rows
              .filter((r) => lower.includes(String(r.term).toLowerCase()))
              .map((r) => ({
                jargonId: String(r.jargon_id),
                scopeSessionKey: String(r.scope_session_key),
                term: String(r.term),
                meaning: String(r.meaning),
                usageExample: String(r.usage_example ?? ""),
                confidence: Number(r.confidence ?? 0.5),
              }));
          }),
      ),

      pickEmojiByTags: Effect.fn("SocialMemoryService.pickEmojiByTags")(function* (tags) {
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.sync(() => {
          const rows = db
            .prepare(
              `SELECT emoji_id, local_path, emotion_tags_json, description, last_used_at
               FROM social_emojis
               ORDER BY COALESCE(last_used_at, 0) ASC
               LIMIT 100`,
            )
            .all() as Array<Record<string, unknown>>;
          if (rows.length === 0) return null;
          const lowerTags = new Set(tags.map((t) => t.toLowerCase()));
          let best: SocialEmojiAsset | null = null;
          let bestScore = -1;
          for (const row of rows) {
            const parsed = parseJsonSafe(String(row.emotion_tags_json));
            const parsedTags = Array.isArray(parsed)
              ? parsed.filter((t): t is string => typeof t === "string")
              : [];
            const overlap = parsedTags.filter((t) => lowerTags.has(t.toLowerCase())).length;
            if (overlap > bestScore) {
              bestScore = overlap;
              best = {
                emojiId: String(row.emoji_id),
                localPath: String(row.local_path),
                emotionTags: parsedTags,
                description: String(row.description),
              };
            }
          }
          if (best) {
            db.prepare(`UPDATE social_emojis SET last_used_at = ? WHERE emoji_id = ?`).run(
              now,
              best.emojiId,
            );
          }
          return best;
        });
      }),
    };
  });

export const layerSocialMemoryService = Layer.effect(
  SocialMemoryService,
  makeSocialMemoryService,
);
