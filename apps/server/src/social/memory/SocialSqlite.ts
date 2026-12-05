import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { DatabaseSync } from "node:sqlite";

export interface SocialSqliteShape {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly hasFts5: boolean;
}

export class SocialSqlite extends Context.Service<SocialSqlite, SocialSqliteShape>()(
  "t3/social/memory/SocialSqlite",
) {}

const CORE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS social_sessions (
  session_key TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  is_group INTEGER NOT NULL DEFAULT 1,
  group_name TEXT NOT NULL DEFAULT '',
  thread_id TEXT,
  base_threshold REAL NOT NULL DEFAULT 0.55,
  last_bot_spoke_at INTEGER,
  recent_spoke_count_10m INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_message_buffer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_key TEXT NOT NULL,
  platform_msg_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  sender_display_name TEXT NOT NULL,
  trust_tier TEXT NOT NULL,
  content_text TEXT NOT NULL,
  media_refs_json TEXT NOT NULL DEFAULT '[]',
  reply_to_msg_id TEXT,
  mentions_bot INTEGER NOT NULL DEFAULT 0,
  is_bot_self INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  processed_state TEXT NOT NULL DEFAULT 'pending',
  UNIQUE(session_key, platform_msg_id)
);

CREATE INDEX IF NOT EXISTS idx_social_msg_session_time
  ON social_message_buffer(session_key, received_at DESC);

CREATE TABLE IF NOT EXISTS social_persons (
  person_id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  trust_tier TEXT NOT NULL DEFAULT 'untrusted_member',
  rapport_score REAL NOT NULL DEFAULT 0.0,
  persona_summary TEXT NOT NULL DEFAULT '',
  traits_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_jargons (
  jargon_id TEXT PRIMARY KEY,
  scope_session_key TEXT NOT NULL,
  term TEXT NOT NULL,
  meaning TEXT NOT NULL,
  usage_example TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0.5,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_episodes (
  episode_id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  involved_person_ids_json TEXT NOT NULL DEFAULT '[]',
  summary_text TEXT NOT NULL,
  embedding_json TEXT,
  occurred_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_emojis (
  emoji_id TEXT PRIMARY KEY,
  file_hash TEXT NOT NULL UNIQUE,
  local_path TEXT NOT NULL,
  emotion_tags_json TEXT NOT NULL,
  description TEXT NOT NULL,
  last_used_at INTEGER
);
`;

const FTS5_SCHEMA_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS social_episodes_fts USING fts5(
  episode_id UNINDEXED,
  summary_text,
  tokenize = 'trigram'
);
`;

export function openSocialSqlite(dbPath: string): SocialSqliteShape {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(CORE_SCHEMA_SQL);
  let hasFts5 = false;
  try {
    db.exec(FTS5_SCHEMA_SQL);
    hasFts5 = true;
  } catch {
    hasFts5 = false;
  }
  return { db, dbPath, hasFts5 };
}

export const layerSocialSqlite = (dbPath: string) =>
  Layer.effect(
    SocialSqlite,
    Effect.gen(function* () {
      if (dbPath !== ":memory:") {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true }).pipe(Effect.ignore);
      }
      return yield* Effect.acquireRelease(
        Effect.sync(() => openSocialSqlite(dbPath)),
        (handle) =>
          Effect.sync(() => {
            handle.db.close();
          }),
      );
    }),
  );
