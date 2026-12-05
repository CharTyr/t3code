import type { BufferedMessageRow } from "../heartflow/SocialBufferStore.ts";

export type OpenAiContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string; readonly detail?: "low" | "high" } };

export const RETRO_RECENT_IMAGE_COUNT = 3;

function formatClockTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatRetroHistoryLine(
  msg: BufferedMessageRow,
  botName: string,
  replyLookup: ReadonlyMap<string, BufferedMessageRow>,
): string {
  const clock = formatClockTime(msg.receivedAt);
  const speaker = msg.isBotSelf ? `${botName}(你)` : msg.senderDisplayName;
  let prefix = "";
  if (msg.replyToMsgId) {
    const quoted = replyLookup.get(msg.replyToMsgId);
    if (quoted) {
      const qSpeaker = quoted.isBotSelf ? `${botName}(你)` : quoted.senderDisplayName;
      prefix = `[回复了${qSpeaker}的消息: ${quoted.contentText.slice(0, 60)}] `;
    }
  }
  return `[${clock}] ${speaker}说：${prefix}${msg.contentText}`;
}

/**
 * Interleaves text and image_url parts matching the training layout of `mai_replier_9b_v3`:
 * recent 3 images use high detail (640px tier), older images downgrade to low detail (128px tier).
 */
export function buildRetroInterleavedUserContent(input: {
  readonly userPromptTemplate: string;
  readonly dialoguePlaceholder: string;
  readonly history: ReadonlyArray<BufferedMessageRow>;
  readonly botName: string;
  readonly maxImages?: number | undefined;
}): ReadonlyArray<OpenAiContentPart> | string {
  const maxImages = input.maxImages ?? 6;
  const replyLookup = new Map<string, BufferedMessageRow>();
  for (const row of input.history) {
    replyLookup.set(row.platformMsgId, row);
  }

  // Collect candidate visual attachments in chronological order.
  const imageSlots: Array<{ readonly msgIndex: number; readonly url: string }> = [];
  for (let i = 0; i < input.history.length; i++) {
    const row = input.history[i]!;
    for (const att of row.attachments) {
      if (att.kind !== "image" && att.kind !== "emoji") continue;
      const url = att.base64
        ? `data:${att.mimeType ?? "image/jpeg"};base64,${att.base64}`
        : (att.url ?? "");
      if (url.length > 0) {
        imageSlots.push({ msgIndex: i, url });
      }
    }
  }

  const retained = maxImages > 0 ? imageSlots.slice(-maxImages) : [];
  if (retained.length === 0) {
    const dialogue = input.history
      .map((row) => formatRetroHistoryLine(row, input.botName, replyLookup))
      .join("\n");
    return input.userPromptTemplate.replace(input.dialoguePlaceholder, dialogue);
  }

  const recentThreshold = Math.max(0, retained.length - RETRO_RECENT_IMAGE_COUNT);
  const perMessageImages = new Map<
    number,
    Array<{ readonly url: string; readonly detail: "high" | "low" }>
  >();
  for (let idx = 0; idx < retained.length; idx++) {
    const slot = retained[idx]!;
    const list = perMessageImages.get(slot.msgIndex) ?? [];
    list.push({
      url: slot.url,
      detail: idx >= recentThreshold ? "high" : "low",
    });
    perMessageImages.set(slot.msgIndex, list);
  }

  const splitIndex = input.userPromptTemplate.indexOf(input.dialoguePlaceholder);
  const prefix =
    splitIndex >= 0 ? input.userPromptTemplate.slice(0, splitIndex) : input.userPromptTemplate;
  const suffix =
    splitIndex >= 0
      ? input.userPromptTemplate.slice(splitIndex + input.dialoguePlaceholder.length)
      : "";

  const parts: Array<OpenAiContentPart> = [];
  let pendingText = prefix;
  let started = false;

  for (let i = 0; i < input.history.length; i++) {
    const row = input.history[i]!;
    const line = formatRetroHistoryLine(row, input.botName, replyLookup);
    pendingText += (started ? "\n" : "") + line;
    started = true;

    const images = perMessageImages.get(i);
    if (images && images.length > 0) {
      parts.push({ type: "text", text: pendingText });
      pendingText = "";
      for (const img of images) {
        parts.push({
          type: "image_url",
          image_url: { url: img.url, detail: img.detail },
        });
      }
    }
  }

  parts.push({ type: "text", text: pendingText + suffix });
  return parts;
}
