import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PersonProfileService } from "./PersonProfileService.ts";
import { SocialMemoryService } from "./SocialMemoryService.ts";
import { SocialSqlite } from "./SocialSqlite.ts";

export interface DistillResult {
  readonly sessionsDistilled: number;
  readonly episodesCreated: number;
  readonly prunedBufferRows: number;
}

export interface IdleMemoryDistillerShape {
  readonly runDistillationPass: (options?: {
    readonly idleThresholdMs?: number | undefined;
    readonly retainBufferDays?: number | undefined;
  }) => Effect.Effect<DistillResult>;
}

export class IdleMemoryDistiller extends Context.Service<
  IdleMemoryDistiller,
  IdleMemoryDistillerShape
>()("t3/social/memory/IdleMemoryDistiller") {}

/**
 * Periodically distills quiet chat windows into compact episodic memories and rapport updates,
 * then prunes old raw chatter from `social_message_buffer` so storage stays bounded.
 */
export const makeIdleMemoryDistiller: Effect.Effect<
  IdleMemoryDistillerShape,
  never,
  SocialSqlite | SocialMemoryService | PersonProfileService
> = Effect.gen(function* () {
  const { db } = yield* SocialSqlite;
  const memory = yield* SocialMemoryService;
  const profiles = yield* PersonProfileService;

  return {
    runDistillationPass: Effect.fn("IdleMemoryDistiller.runDistillationPass")(function* (options) {
      const now = Date.now();
      const idleThresholdMs = options?.idleThresholdMs ?? 15 * 60 * 1000;
      const retainBufferDays = options?.retainBufferDays ?? 7;
      const idleCutoff = now - idleThresholdMs;

      const quietSessions = db
        .prepare(
          `SELECT session_key, MAX(received_at) AS last_msg_at, COUNT(*) AS msg_cnt
           FROM social_message_buffer
           WHERE processed_state = 'handled' AND is_bot_self = 0
           GROUP BY session_key
           HAVING last_msg_at <= ? AND msg_cnt >= 2`,
        )
        .all(idleCutoff) as Array<Record<string, unknown>>;

      let sessionsDistilled = 0;
      let episodesCreated = 0;

      for (const session of quietSessions) {
        const sessionKey = String(session.session_key);
        const rows = db
          .prepare(
            `SELECT id, person_id, sender_display_name, content_text, received_at
             FROM social_message_buffer
             WHERE session_key = ? AND processed_state = 'handled'
             ORDER BY received_at ASC
             LIMIT 30`,
          )
          .all(sessionKey) as Array<Record<string, unknown>>;

        if (rows.length < 2) continue;

        const involvedPersonIds = [
          ...new Set(
            rows
              .map((r) => String(r.person_id))
              .filter((id) => !id.startsWith("bot:")),
          ),
        ];

        const digestLines = rows
          .slice(0, 12)
          .map((r) => `${String(r.sender_display_name)}: ${String(r.content_text).slice(0, 80)}`);

        const summaryText = `群聊片段摘要（共${rows.length}条）：${digestLines.join(" | ").slice(0, 500)}`;

        yield* memory.recordEpisode({
          sessionKey,
          involvedPersonIds,
          summaryText,
          occurredAt: Number(rows[rows.length - 1]!.received_at),
        });
        episodesCreated += 1;
        sessionsDistilled += 1;

        for (const personId of involvedPersonIds) {
          yield* profiles.adjustRapport(personId, 0.02);
        }

        const ids = rows.map((r) => Number(r.id));
        const placeholders = ids.map(() => "?").join(",");
        db.prepare(
          `UPDATE social_message_buffer SET processed_state = 'distilled' WHERE id IN (${placeholders})`,
        ).run(...ids);
      }

      const pruneCutoff = now - retainBufferDays * 24 * 60 * 60 * 1000;
      const pruned = db
        .prepare(
          `DELETE FROM social_message_buffer WHERE processed_state != 'pending' AND received_at < ?`,
        )
        .run(pruneCutoff);

      return {
        sessionsDistilled,
        episodesCreated,
        prunedBufferRows: Number(pruned.changes ?? 0),
      };
    }),
  };
});

export const layerIdleMemoryDistiller = Layer.effect(
  IdleMemoryDistiller,
  makeIdleMemoryDistiller,
);
