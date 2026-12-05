import { describe, expect, it } from "@effect/vitest";
import { sanitizeReplyText, splitIntoNaturalBubbles } from "./BubbleSplitter.ts";

describe("BubbleSplitter", () => {
  it("strips accidental speaker prefixes and enclosing quotes", () => {
    expect(sanitizeReplyText("麦麦(你)说：确实笑死", "麦麦")).toBe("确实笑死");
    expect(sanitizeReplyText("“行吧那我看看”", "麦麦")).toBe("行吧那我看看");
  });

  it("splits multi-sentence replies into natural bubbles with quote only on the first bubble", () => {
    const bubbles = splitIntoNaturalBubbles({
      rawText: "等下我翻下记录。好像上次老王确实说过这话！真的绷不住了。",
      botName: "麦麦",
      quoteMessageId: "msg_99",
    });

    expect(bubbles.length).toBe(3);
    expect(bubbles[0]?.kind === "text" && bubbles[0].quoteMessageId).toBe("msg_99");
    expect(bubbles[1]?.kind === "text" && bubbles[1].quoteMessageId).toBeNull();
  });
});
