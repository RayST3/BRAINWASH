import { describe, expect, it } from "vitest";
import { collectInsights, computeCacheStats, formatContextFlex, formatCount, formatDuration, kindLabel, statusLabel, usageLabel } from "./utils";

describe("utils", () => {
  it("formats counts", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1500)).toBe("1.5k");
    expect(formatCount(1_000_000)).toBe("1M");
    expect(formatCount(2_600_000)).toBe("2.6M");
  });

  it("formats durations", () => {
    expect(formatDuration(9)).toBe("9s");
    expect(formatDuration(75)).toBe("1:15");
  });

  it("labels kinds and statuses", () => {
    expect(kindLabel("contradiction")).toBe("Contradiction");
    expect(kindLabel("weird")).toBe("weird");
    expect(statusLabel("generating")).toBe("Generating");
    expect(statusLabel(undefined)).toBe("Unknown");
  });

  it("summarizes usage", () => {
    expect(usageLabel({ input_tokens: 1200, cache_read_tokens: 900 })).toBe("1.2k tokens in · 900 cached");
    expect(usageLabel(null)).toBe("");
  });

  it("computes 4M context flex and KV-cache stats", () => {
    const library = {
      curriculum_usage: { input_tokens: 842_000, cache_read_tokens: 0 },
      cache_stats: { input_tokens: 1_000_000, cache_read_tokens: 910_000, cache_pct: 91 },
    };
    const stats = computeCacheStats(library, []);
    expect(stats.libraryTokens).toBe(842_000);
    expect(stats.cachePct).toBe(91);
    expect(formatContextFlex(library, [])).toBe("842k / 4.0M tokens · 0 RAG · 91% KV-cached");
  });

  it("collects cross-library insights from feed items", () => {
    const insights = collectInsights([
      {
        bundle_id: "b1",
        title: "Nyquist",
        chapter_ref: "Ch. 4",
        skill: "graph",
        faux_comments: [
          { author: "@maya", kind: "contradiction", text: "Conflict!", receipts: [{ source: "a.pdf", location: "p.1", quote: "x" }] },
        ],
      },
    ]);
    expect(insights).toHaveLength(1);
    expect(insights[0].bundleId).toBe("b1");
    expect(insights[0].kind).toBe("contradiction");
  });
});
