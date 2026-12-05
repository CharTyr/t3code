import type {
  OutboundBubbleItem,
  SocialInboundMessage,
  SocialMediaAttachment,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { parseJsonSafe, stringifyJsonSafe } from "../jsonCodec.ts";

export class ImTransportError extends Schema.TaggedError<ImTransportError>()(
  "ImTransportError",
  {
    sessionKey: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `[ImTransport:${this.sessionKey}] ${this.message}`;
  }
}

export interface ImOutboundTransport {
  readonly sendBubble: (
    sessionKey: string,
    bubble: OutboundBubbleItem,
  ) => Effect.Effect<void, ImTransportError>;
}

export interface OneBotNapCatConfig {
  readonly wsUrl: string;
  readonly accessToken?: string | undefined;
  readonly botSelfId: string;
}

interface OneBotSegment {
  readonly type: string;
  readonly data?: Record<string, unknown> | undefined;
}

interface OneBotMessageEvent {
  readonly post_type?: string;
  readonly message_type?: "group" | "private";
  readonly message_id?: number | string;
  readonly group_id?: number | string;
  readonly user_id?: number | string;
  readonly raw_message?: string;
  readonly message?: ReadonlyArray<OneBotSegment> | string;
  readonly sender?: {
    readonly card?: string;
    readonly nickname?: string;
  };
  readonly time?: number;
}

export function parseOneBotSessionKey(sessionKey: string): {
  readonly isGroup: boolean;
  readonly targetId: string;
} | null {
  const parts = sessionKey.split(":");
  if (parts.length !== 3 || parts[0] !== "onebot") return null;
  if (parts[1] === "group") return { isGroup: true, targetId: parts[2]! };
  if (parts[1] === "private") return { isGroup: false, targetId: parts[2]! };
  return null;
}

export function normalizeOneBotEvent(
  event: OneBotMessageEvent,
  botSelfId: string,
  fallbackNowMs = 0,
): SocialInboundMessage | null {
  if (event.post_type !== "message") return null;
  if (event.message_type !== "group" && event.message_type !== "private") return null;
  const userId = event.user_id !== undefined ? String(event.user_id) : "";
  if (userId.length === 0 || userId === botSelfId) return null;

  const isGroup = event.message_type === "group";
  const targetId = isGroup ? String(event.group_id ?? "") : userId;
  if (targetId.length === 0) return null;

  const sessionKey = `onebot:${isGroup ? "group" : "private"}:${targetId}`;
  const displayName =
    event.sender?.card?.trim() || event.sender?.nickname?.trim() || `QQ_${userId}`;

  const textParts: Array<string> = [];
  const attachments: Array<SocialMediaAttachment> = [];
  let mentionsBot = !isGroup;
  let replyToMessageId: string | null = null;

  if (Array.isArray(event.message)) {
    for (const seg of event.message) {
      const data = seg.data ?? {};
      if (seg.type === "text" && typeof data.text === "string") {
        textParts.push(data.text);
      } else if (seg.type === "at") {
        const qq = String(data.qq ?? "");
        if (qq === botSelfId || qq === "all") mentionsBot = true;
        textParts.push(`@${qq}`);
      } else if (seg.type === "reply" && data.id !== undefined) {
        replyToMessageId = String(data.id);
      } else if (seg.type === "image") {
        const url = typeof data.url === "string" ? data.url : undefined;
        const isEmoji = Number(data.subType ?? data.sub_type ?? 0) === 1;
        attachments.push({
          kind: isEmoji ? "emoji" : "image",
          url,
          description: typeof data.summary === "string" ? data.summary : undefined,
        });
        textParts.push(isEmoji ? "[表情包]" : "[图片]");
      }
    }
  } else if (typeof event.raw_message === "string") {
    textParts.push(event.raw_message);
  }

  return {
    sessionKey,
    platform: "onebot",
    isGroup,
    platformMessageId: String(event.message_id ?? fallbackNowMs),
    senderPlatformUserId: userId,
    senderDisplayName: displayName,
    text: textParts.join("").trim(),
    mentionsBot,
    replyToMessageId,
    attachments,
    receivedAtMs:
      typeof event.time === "number" && event.time > 0 ? event.time * 1000 : fallbackNowMs,
  };
}

export class OneBotNapCatDriver implements ImOutboundTransport {
  private readonly config: OneBotNapCatConfig;
  private readonly onMessage: (message: SocialInboundMessage) => void;
  private readonly fs: FileSystem.FileSystem;
  private socket: WebSocket | null = null;
  private closed = false;

  constructor(
    config: OneBotNapCatConfig,
    onMessage: (message: SocialInboundMessage) => void,
    fs: FileSystem.FileSystem,
  ) {
    this.config = config;
    this.onMessage = onMessage;
    this.fs = fs;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    this.socket?.close();
    this.socket = null;
  }

  private connect(): void {
    if (this.closed) return;
    const url = new URL(this.config.wsUrl);
    if (this.config.accessToken) {
      url.searchParams.set("access_token", this.config.accessToken);
    }

    const ws = new WebSocket(url.toString());
    this.socket = ws;

    ws.addEventListener("message", (ev) => {
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data);
      const parsed = parseJsonSafe(raw);
      if (typeof parsed !== "object" || parsed === null) return;
      const normalized = normalizeOneBotEvent(
        parsed as OneBotMessageEvent,
        this.config.botSelfId,
      );
      if (normalized) {
        this.onMessage(normalized);
      }
    });

    ws.addEventListener("error", () => {
      ws.close();
    });
  }

  sendBubble(sessionKey: string, bubble: OutboundBubbleItem): Effect.Effect<void, ImTransportError> {
    const self = this;
    return Effect.gen(function* () {
      const target = parseOneBotSessionKey(sessionKey);
      if (!target) {
        return yield* new ImTransportError({
          sessionKey,
          message: `Unsupported OneBot sessionKey: ${sessionKey}`,
        });
      }
      if (!self.socket || self.socket.readyState !== WebSocket.OPEN) {
        return yield* new ImTransportError({
          sessionKey,
          message: "OneBot WebSocket is not connected",
        });
      }

      const segments: Array<OneBotSegment> = [];
      if (bubble.kind === "text") {
        if (bubble.quoteMessageId) {
          segments.push({ type: "reply", data: { id: bubble.quoteMessageId } });
        }
        segments.push({ type: "text", data: { text: bubble.text } });
      } else {
        const bytes = yield* self.fs
          .readFile(bubble.localPath)
          .pipe(Effect.orElseSucceed(() => null));
        const fileUri = bytes
          ? `base64://${Buffer.from(bytes).toString("base64")}`
          : `file://${bubble.localPath}`;
        segments.push({ type: "image", data: { file: fileUri } });
      }

      const action = target.isGroup ? "send_group_msg" : "send_private_msg";
      const params = target.isGroup
        ? { group_id: Number(target.targetId) || target.targetId, message: segments }
        : { user_id: Number(target.targetId) || target.targetId, message: segments };
      const echoTs = yield* Clock.currentTimeMillis;

      const payload = stringifyJsonSafe({
        action,
        params,
        echo: `t3_maibot_${echoTs}`,
      });

      const activeSocket = self.socket;
      yield* Effect.try({
        try: () => {
          activeSocket.send(payload);
        },
        catch: (cause) =>
          new ImTransportError({
            sessionKey,
            message: String(cause),
            cause,
          }),
      });
    });
  }
}
