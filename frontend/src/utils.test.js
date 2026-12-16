import { describe, expect, it } from "vitest";
import { formatCount, formatDuration, kindLabel, statusLabel, usageLabel } from "./utils";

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
});
