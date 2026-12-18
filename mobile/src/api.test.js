import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "android" },
}));
vi.mock("expo-constants", () => ({ default: { executionEnvironment: "storeClient" }, ExecutionEnvironment: { StoreClient: "storeClient" } }));
vi.mock("expo-device", () => ({ modelName: "Pixel" }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
  AndroidImportance: { HIGH: 4 },
}));
vi.mock("expo-file-system", () => ({ File: class {}, Paths: { cache: "" } }));
vi.mock("expo-sharing", () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));

import { api, inlineAnimationScripts, referencedVendorScripts, resolveAnimationAssetUrls } from "./api/client";
import { buildApiUrl, normalizeBaseUrl, resetApiBaseUrl, setApiBaseUrlInMemory } from "./api/config";
import { parseSseBuffer } from "./api/events";
import { buildSseNotificationPayload } from "./notifications";
import { collectInsights, computeCacheStats, formatCount, slugifyFilename } from "./utils";

describe("mobile pure helpers", () => {
  it("normalizes LAN and HTTPS backend URLs", () => {
    expect(normalizeBaseUrl("192.168.1.42:8000/")).toBe("http://192.168.1.42:8000");
    expect(normalizeBaseUrl("https://api.savant.dev///")).toBe("https://api.savant.dev");
    expect(buildApiUrl("/api/health", "192.168.1.42:8000")).toBe("http://192.168.1.42:8000/api/health");
  });

  it("rewrites animation asset paths for mobile WebView HTML", () => {
    const html = '<script src="/api/animation-assets/gsap.min.js"></script>';
    expect(resolveAnimationAssetUrls(html, "http://192.168.1.42:8000")).toBe(
      '<script src="http://192.168.1.42:8000/api/animation-assets/gsap.min.js"></script>',
    );
  });

  it("parses incremental SSE chunks and preserves partial trailing frames", () => {
    const chunk1 = ': keepalive\n\ndata: {"type":"library_progress","stage":"Reading"}\n\ndata: {"type":"reel_st';
    const r1 = parseSseBuffer(chunk1);
    expect(r1.events).toEqual([{ type: "library_progress", stage: "Reading" }]);
    expect(r1.remainder).toBe('data: {"type":"reel_st');

    const chunk2 = 'arted","topic_id":"t1"}\n\n';
    const r2 = parseSseBuffer(r1.remainder + chunk2);
    expect(r2.events).toEqual([{ type: "reel_started", topic_id: "t1" }]);
    expect(r2.remainder).toBe("");
  });

  it("computes cache stats, insights, and safe export filenames", () => {
    expect(formatCount(2_600_000)).toBe("2.6M");
    expect(slugifyFilename("Nyquist Theorem & Aliasing!")).toBe("nyquist-theorem-aliasing.html");
    const stats = computeCacheStats({
      curriculum_usage: { input_tokens: 900_000, cache_read_tokens: 0 },
      cache_stats: { input_tokens: 1_000_000, cache_read_tokens: 920_000 },
    });
    expect(stats.cachePct).toBe(92);
    const insights = collectInsights([
      { bundle_id: "b1", title: "Clock", faux_comments: [{ author: "@s", kind: "gap", text: "Missing" }] },
    ]);
    expect(insights).toHaveLength(1);
    expect(insights[0].kind).toBe("gap");
  });

  it("extracts and inlines vendored GSAP/Three scripts for WebView playback", () => {
    const html = '<script src="/api/animation-assets/gsap.min.js"></script><script src="http://192.168.1.5:8000/api/animation-assets/three.min.js"></script>';
    expect(referencedVendorScripts(html)).toEqual(["gsap.min.js", "three.min.js"]);
    const out = inlineAnimationScripts(html, {
      "gsap.min.js": "window.gsap={};</script>",
      "three.min.js": "window.THREE={};",
    });
    expect(out).toBe("<script>window.gsap={};<\\/script></script><script>window.THREE={};</script>");
  });

  it("maps SSE lifecycle and reply events into notification payloads", () => {
    expect(buildSseNotificationPayload({ type: "curriculum_ready", topic_count: 18, queued_count: 4 })).toEqual({
      title: "Finished reading",
      body: "18 topics mapped — generating first 4 reels",
      data: { type: "curriculum_ready" },
    });
    expect(buildSseNotificationPayload({ type: "reel_ready", bundle_id: "b1", title: "Nyquist" })).toEqual({
      title: "New reel ready",
      body: "Nyquist",
      data: { type: "reel_ready", bundle_id: "b1" },
    });
    expect(buildSseNotificationPayload({ type: "comment_reply", bundle_id: "b1", title: "Nyquist", answer: "2x max bandwidth" })).toEqual({
      title: "Savant answered a comment",
      body: "Nyquist: 2x max bandwidth",
      data: { type: "comment_reply", bundle_id: "b1" },
    });
    expect(buildSseNotificationPayload({ type: "dm_reply", thread_id: "t9", answer: "See Ch. 4" })).toEqual({
      title: "Savant replied in DMs",
      body: "See Ch. 4",
      data: { type: "dm_reply", thread_id: "t9" },
    });
  });

  it("uploads picked native files via XMLHttpRequest to bypass Expo fetch FormData rejection", async () => {
    setApiBaseUrlInMemory("http://192.168.1.42:8000");
    const sent = [];
    class MockFormData {
      constructor() {
        this.parts = [];
      }
      append(key, value, filename) {
        this.parts.push(filename ? [key, value, filename] : [key, value]);
      }
    }
    class MockXHR {
      open(method, url) {
        this.method = method;
        this.url = url;
      }
      send(body) {
        sent.push({ method: this.method, url: this.url, timeout: this.timeout, body });
        this.status = 201;
        this.responseText = JSON.stringify({ added: [{ id: "d1" }] });
        this.onload();
      }
    }
    const origFormData = globalThis.FormData;
    const origXHR = globalThis.XMLHttpRequest;
    globalThis.FormData = MockFormData;
    globalThis.XMLHttpRequest = MockXHR;
    try {
      const res = await api.upload([{ uri: "file:///cache/book.pdf", name: "book.pdf", mimeType: "application/pdf" }]);
      expect(res).toEqual({ added: [{ id: "d1" }] });
      expect(sent[0].method).toBe("POST");
      expect(sent[0].url).toBe("http://192.168.1.42:8000/api/library");
      expect(sent[0].timeout).toBe(120_000);
      expect(sent[0].body.parts).toEqual([
        ["files", { uri: "file:///cache/book.pdf", name: "book.pdf", type: "application/pdf" }],
      ]);

      const blob = { name: "notes.pdf" };
      await api.upload([{ file: blob, name: "notes.pdf" }]);
      expect(sent[1].body.parts).toEqual([["files", blob, "notes.pdf"]]);
    } finally {
      globalThis.FormData = origFormData;
      globalThis.XMLHttpRequest = origXHR;
      await resetApiBaseUrl();
    }
  });

  it("falls back to non-streaming DM POST when XHR SSE fails before receiving stream data", async () => {
    setApiBaseUrlInMemory("http://192.168.1.42:8000");
    const origXHR = globalThis.XMLHttpRequest;
    const origFetch = globalThis.fetch;
    let capturedTimeout = 0;

    class DropXHR {
      open() {}
      setRequestHeader() {}
      send() {
        capturedTimeout = this.timeout;
        this.onerror();
      }
    }
    globalThis.XMLHttpRequest = DropXHR;
    globalThis.fetch = async (url, opts) => {
      if (url.endsWith("/api/dms/dm1") && (!opts?.method || opts.method === "GET")) {
        return { ok: true, status: 200, json: async () => ({ id: "dm1", messages: [] }) };
      }
      if (url.endsWith("/api/dms/dm1/messages") && opts?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ question: "Explain", answer: "Fallback answer", usage: null }),
        };
      }
      throw new Error(`Unexpected fetch ${url}`);
    };
    try {
      const res = await api.sendDmStream("dm1", "Explain");
      expect(capturedTimeout).toBe(300_000);
      expect(res).toEqual({
        message: { question: "Explain", answer: "Fallback answer", usage: null },
      });
    } finally {
      globalThis.XMLHttpRequest = origXHR;
      globalThis.fetch = origFetch;
      await resetApiBaseUrl();
    }
  });
});
