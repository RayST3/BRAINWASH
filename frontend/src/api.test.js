import { describe, expect, it } from "vitest";
import { apiUrl, normalizeApiBase, resolveAnimationAssetUrls } from "./api";

describe("api decoupling helpers", () => {
  it("normalizes base URLs and builds absolute paths", () => {
    expect(normalizeApiBase(" https://api.savant.dev/// ")).toBe("https://api.savant.dev");
    expect(apiUrl("/api/feed", "")).toBe("/api/feed");
    expect(apiUrl("/api/feed", "https://api.savant.dev/")).toBe("https://api.savant.dev/api/feed");
  });

  it("rewrites animation asset paths for cross-origin iframes", () => {
    const html = '<script src="/api/animation-assets/gsap.min.js"></script><style>@font-face{src:url("/api/animation-assets/inter.woff2")}</style>';
    expect(resolveAnimationAssetUrls(html, "")).toBe(html);
    expect(resolveAnimationAssetUrls(html, "https://api.savant.dev/")).toBe(
      '<script src="https://api.savant.dev/api/animation-assets/gsap.min.js"></script><style>@font-face{src:url("https://api.savant.dev/api/animation-assets/inter.woff2")}</style>',
    );
  });
});
