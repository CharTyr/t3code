import { describe, expect, it } from "@effect/vitest";
import { computeWillingnessPolicy } from "./WillingnessPolicy.ts";

describe("WillingnessPolicy", () => {
  it("raises effective threshold right after the bot spoke and decays smoothly", () => {
    const immediate = computeWillingnessPolicy({
      isGroup: true,
      baseThreshold: 0.55,
      secondsSinceLastBotSpoke: 2,
      recentSpokeCount10m: 2,
      mentionsBot: false,
      senderTrustTier: "untrusted_member",
      senderRapport: 0,
    });
    const cooledDown = computeWillingnessPolicy({
      isGroup: true,
      baseThreshold: 0.55,
      secondsSinceLastBotSpoke: 180,
      recentSpokeCount10m: 2,
      mentionsBot: false,
      senderTrustTier: "untrusted_member",
      senderRapport: 0,
    });

    expect(immediate.effectiveThreshold).toBeGreaterThan(cooledDown.effectiveThreshold);
    expect(immediate.shouldSpeak(0.7)).toBe(false);
    expect(cooledDown.shouldSpeak(0.7)).toBe(true);
  });

  it("bypasses group threshold for private chats and explicit owner @mentions", () => {
    const privatePolicy = computeWillingnessPolicy({
      isGroup: false,
      baseThreshold: 0.8,
      secondsSinceLastBotSpoke: 0,
      recentSpokeCount10m: 10,
      mentionsBot: false,
      senderTrustTier: "untrusted_member",
      senderRapport: 0,
    });
    expect(privatePolicy.forceBypass).toBe(true);
    expect(privatePolicy.shouldSpeak(0.05)).toBe(true);

    const ownerMention = computeWillingnessPolicy({
      isGroup: true,
      baseThreshold: 0.8,
      secondsSinceLastBotSpoke: 1,
      recentSpokeCount10m: 8,
      mentionsBot: true,
      senderTrustTier: "owner",
      senderRapport: 0.5,
    });
    expect(ownerMention.forceBypass).toBe(true);
    expect(ownerMention.shouldSpeak(0.1)).toBe(true);
  });
});
