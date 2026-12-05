import type { OutboundBubbleItem } from "@t3tools/contracts";
import type { SocialEmojiAsset } from "../memory/SocialMemoryService.ts";

/**
 * Cleans stray speaker prefixes / markdown artifacts and splits a pure-text reply
 * (from `mai_replier` or standard models) into 1–3 natural IM bubbles with human typing delays.
 */
export function sanitizeReplyText(raw: string, botName: string): string {
  let cleaned = raw.trim();
  // Strip accidental speaker prefix like "麦麦：" or "麦麦(你)说："
  const prefixPattern = new RegExp(`^${botName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\(你\\))?(?:说)?[:：]\\s*`);
  cleaned = cleaned.replace(prefixPattern, "");
  // Strip enclosing quotes
  if (
    (cleaned.startsWith("“") && cleaned.endsWith("”")) ||
    (cleaned.startsWith('"') && cleaned.endsWith('"'))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function estimateTypingDelayMs(text: string, isFirstBubble: boolean): number {
  const base = isFirstBubble ? 250 : 650;
  const perChar = Math.min(2800, text.length * 65);
  return Math.max(150, Math.min(4500, base + perChar));
}

export function splitIntoNaturalBubbles(input: {
  readonly rawText: string;
  readonly botName: string;
  readonly quoteMessageId: string | null;
  readonly sticker?: SocialEmojiAsset | null | undefined;
  readonly maxBubbles?: number | undefined;
}): ReadonlyArray<OutboundBubbleItem> {
  const maxBubbles = Math.max(1, Math.min(4, input.maxBubbles ?? 3));
  const cleaned = sanitizeReplyText(input.rawText, input.botName);
  const bubbles: Array<OutboundBubbleItem> = [];

  if (cleaned.length > 0) {
    const rawLines = cleaned
      .split(/\n+/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    let segments: Array<string> = [];
    if (rawLines.length > 1) {
      segments = rawLines;
    } else if (cleaned.length > 26) {
      // Split longer single-line replies on sentence boundaries while keeping fragments natural.
      const parts = cleaned
        .split(/(?<=[。！？!?])\s*/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      segments = parts.length > 1 ? parts : [cleaned];
    } else {
      segments = [cleaned];
    }

    // Merge overflow segments into the last allowed bubble.
    if (segments.length > maxBubbles) {
      const head = segments.slice(0, maxBubbles - 1);
      const tail = segments.slice(maxBubbles - 1).join(" ");
      segments = [...head, tail];
    }

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      bubbles.push({
        kind: "text",
        text: seg,
        quoteMessageId: i === 0 ? input.quoteMessageId : null,
        typingDelayMs: estimateTypingDelayMs(seg, i === 0),
      });
    }
  }

  if (input.sticker) {
    bubbles.push({
      kind: "sticker",
      emojiId: input.sticker.emojiId,
      localPath: input.sticker.localPath,
      typingDelayMs: bubbles.length === 0 ? 300 : 700,
    });
  }

  return bubbles;
}
