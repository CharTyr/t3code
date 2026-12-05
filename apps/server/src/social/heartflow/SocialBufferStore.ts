import type {
  SocialInboundMessage,
  SocialMediaAttachment,
  SocialTrustTier,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { FormattedBatchMessage } from "../decision/DecisionAdapter.ts";
import { parseJsonSafe, stringifyJsonSafe } from "../jsonCodec.ts";
import { SocialSqlite } from "../memory/SocialSqlite.ts";

export interface BufferedMessageRow {
  readonly id: number;
  readonly sessionKey: string;
  readonly platformMsgId: string;
  readonly personId: string;
  readonly senderDisplayName: string;
  readonly trustTier: SocialTrustTier;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<SocialMediaAttachment>;
  readonly replyToMsgId: string | null;
  readonly mentionsBot: boolean;
  readonly isBotSelf: boolean;
  readonly receivedAt: number;
}

export interface SessionMetaRecord {
  readonly sessionKey: string;
  readonly platform: string;
  readonly isGroup: boolean;
  readonly groupName: string;
  readonly threadId: string | null;
  readonly baseThreshold: number;
  readonly lastBotSpokeAt: number | null;
  readonly recentSpokeCount10m: number;
}

export interface SocialBufferStoreShape {
  readonly ingestMessage: (input: {
    readonly message: SocialInboundMessage;
    readonly personId: string;
    readonly trustTier: SocialTrustTier;
    readonly isBotSelf?: boolean | undefined;
    readonly defaultBaseThreshold: number;
  }) => Effect.Effect<{ readonly inserted: boolean; readonly rowId: number }>;
  readonly getRecentMessages: (
    sessionKey: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<BufferedMessageRow>>;
  readonly getPendingMessages: (
    sessionKey: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<BufferedMessageRow>>;
  readonly markMessagesProcessed: (
    ids: ReadonlyArray<number>,
    state: "gated_out" | "handled",
  ) => Effect.Effect<void>;
  readonly countExternalMessagesSince: (
    sessionKey: string,
    sinceMs: number,
  ) => Effect.Effect<number>;
  readonly getSessionMeta: (sessionKey: string) => Effect.Effect<SessionMetaRecord | null>;
  readonly bindSessionThread: (sessionKey: string, threadId: string) => Effect.Effect<void>;
  readonly recordBotSpoke: (sessionKey: string) => Effect.Effect<void>;
}

export class SocialBufferStore extends Context.Service<
  SocialBufferStore,
  SocialBufferStoreShape
>()("t3/social/heartflow/SocialBufferStore") {}

function parseAttachments(raw: unknown): ReadonlyArray<SocialMediaAttachment> {
  if (typeof raw !== "string") return [];
  const parsed = parseJsonSafe(raw);
  return Array.isArray(parsed) ? (parsed as Array<SocialMediaAttachment>) : [];
}

function mapRow(row: Record<string, unknown>): BufferedMessageRow {
  const tier =
    row.trust_tier === "owner" || row.trust_tier === "trusted_member"
      ? row.trust_tier
      : "untrusted_member";
  return {
    id: Number(row.id),
    sessionKey: String(row.session_key),
    platformMsgId: String(row.platform_msg_id),
    personId: String(row.person_id),
    senderDisplayName: String(row.sender_display_name),
    trustTier: tier,
    contentText: String(row.content_text),
    attachments: parseAttachments(row.media_refs_json),
    replyToMsgId: typeof row.reply_to_msg_id === "string" ? row.reply_to_msg_id : null,
    mentionsBot: Number(row.mentions_bot ?? 0) === 1,
    isBotSelf: Number(row.is_bot_self ?? 0) === 1,
    receivedAt: Number(row.received_at),
  };
}

export function formatBatchForDecision(
  messages: ReadonlyArray<BufferedMessageRow>,
  nowMs: number,
): ReadonlyArray<FormattedBatchMessage> {
  return messages.map((msg, idx) => ({
    slot: `msg_${idx}`,
    relativeSeconds: Math.max(0, Math.round((nowMs - msg.receivedAt) / 1000)),
    senderName: msg.senderDisplayName,
    trustTier: msg.trustTier,
    text: msg.contentText,
    mentionsBot: msg.mentionsBot,
    attachments: msg.attachments,
  }));
}

export const makeSocialBufferStore: Effect.Effect<SocialBufferStoreShape, never, SocialSqlite> =
  Effect.gen(function* () {
    const { db } = yield* SocialSqlite;

    return {
      ingestMessage: Effect.fn("SocialBufferStore.ingestMessage")(function* (input) {
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.sync(() => {
          const msg = input.message;
          db.prepare(
            `INSERT INTO social_sessions (session_key, platform, is_group, group_name, base_threshold, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(session_key) DO UPDATE SET
               group_name = CASE WHEN excluded.group_name != '' THEN excluded.group_name ELSE social_sessions.group_name END,
               updated_at = excluded.updated_at`,
          ).run(
            msg.sessionKey,
            msg.platform,
            msg.isGroup ? 1 : 0,
            msg.groupName ?? "",
            input.defaultBaseThreshold,
            now,
          );

          const res = db
            .prepare(
              `INSERT OR IGNORE INTO social_message_buffer
               (session_key, platform_msg_id, person_id, sender_display_name, trust_tier, content_text, media_refs_json, reply_to_msg_id, mentions_bot, is_bot_self, received_at, processed_state)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              msg.sessionKey,
              msg.platformMessageId,
              input.personId,
              msg.senderDisplayName,
              input.trustTier,
              msg.text,
              stringifyJsonSafe(msg.attachments),
              msg.replyToMessageId,
              msg.mentionsBot ? 1 : 0,
              input.isBotSelf ? 1 : 0,
              msg.receivedAtMs,
              input.isBotSelf ? "handled" : "pending",
            );

          return {
            inserted: Number(res.changes ?? 0) > 0,
            rowId: Number(res.lastInsertRowid ?? 0),
          };
        });
      }),

      getRecentMessages: Effect.fn("SocialBufferStore.getRecentMessages")((sessionKey, limit) =>
        Effect.sync(() => {
          const rows = db
            .prepare(
              `SELECT * FROM social_message_buffer
               WHERE session_key = ?
               ORDER BY received_at DESC, id DESC
               LIMIT ?`,
            )
            .all(sessionKey, limit) as Array<Record<string, unknown>>;
          return rows.map(mapRow).toReversed();
        }),
      ),

      getPendingMessages: Effect.fn("SocialBufferStore.getPendingMessages")((sessionKey, limit) =>
        Effect.sync(() => {
          const rows = db
            .prepare(
              `SELECT * FROM social_message_buffer
               WHERE session_key = ? AND processed_state = 'pending' AND is_bot_self = 0
               ORDER BY received_at ASC, id ASC
               LIMIT ?`,
            )
            .all(sessionKey, limit) as Array<Record<string, unknown>>;
          return rows.map(mapRow);
        }),
      ),

      markMessagesProcessed: Effect.fn("SocialBufferStore.markMessagesProcessed")((ids, state) =>
        Effect.sync(() => {
          if (ids.length === 0) return;
          const placeholders = ids.map(() => "?").join(",");
          db.prepare(
            `UPDATE social_message_buffer SET processed_state = ? WHERE id IN (${placeholders})`,
          ).run(state, ...ids);
        }),
      ),

      countExternalMessagesSince: Effect.fn("SocialBufferStore.countExternalMessagesSince")(
        (sessionKey, sinceMs) =>
          Effect.sync(() => {
            const row = db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM social_message_buffer
                 WHERE session_key = ? AND is_bot_self = 0 AND received_at > ?`,
              )
              .get(sessionKey, sinceMs) as { cnt?: number } | undefined;
            return Number(row?.cnt ?? 0);
          }),
      ),

      getSessionMeta: Effect.fn("SocialBufferStore.getSessionMeta")((sessionKey) =>
        Effect.sync(() => {
          const row = db
            .prepare(`SELECT * FROM social_sessions WHERE session_key = ?`)
            .get(sessionKey) as Record<string, unknown> | undefined;
          if (!row) return null;
          return {
            sessionKey: String(row.session_key),
            platform: String(row.platform),
            isGroup: Number(row.is_group) === 1,
            groupName: String(row.group_name ?? ""),
            threadId: typeof row.thread_id === "string" ? row.thread_id : null,
            baseThreshold: Number(row.base_threshold ?? 0.55),
            lastBotSpokeAt:
              typeof row.last_bot_spoke_at === "number" ? row.last_bot_spoke_at : null,
            recentSpokeCount10m: Number(row.recent_spoke_count_10m ?? 0),
          };
        }),
      ),

      bindSessionThread: Effect.fn("SocialBufferStore.bindSessionThread")(function* (
        sessionKey,
        threadId,
      ) {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sync(() => {
          db.prepare(
            `UPDATE social_sessions SET thread_id = ?, updated_at = ? WHERE session_key = ?`,
          ).run(threadId, now, sessionKey);
        });
      }),

      recordBotSpoke: Effect.fn("SocialBufferStore.recordBotSpoke")(function* (sessionKey) {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sync(() => {
          const tenMinAgo = now - 10 * 60 * 1000;
          const cntRow = db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM social_message_buffer
               WHERE session_key = ? AND is_bot_self = 1 AND received_at >= ?`,
            )
            .get(sessionKey, tenMinAgo) as { cnt?: number } | undefined;
          db.prepare(
            `UPDATE social_sessions SET last_bot_spoke_at = ?, recent_spoke_count_10m = ?, updated_at = ? WHERE session_key = ?`,
          ).run(now, Number(cntRow?.cnt ?? 0) + 1, now, sessionKey);
        });
      }),
    };
  });

export const layerSocialBufferStore = Layer.effect(SocialBufferStore, makeSocialBufferStore);
