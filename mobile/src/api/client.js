import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { slugifyFilename } from "../utils";
import { buildApiUrl, getApiBaseUrl } from "./config";
import { parseSseBuffer } from "./events";

async function request(path, options = {}) {
  const response = await fetch(buildApiUrl(path), options);
  if (!response.ok) {
    let detail = response.statusText || `HTTP ${response.status}`;
    try {
      const body = await response.json();
      detail = body?.detail || detail;
    } catch {
      // keep fallback detail
    }
    throw new Error(detail);
  }
  if (response.status === 204) return null;
  return response.json();
}

const bundleCache = new Map();
const scriptCache = new Map();
const VENDOR_SCRIPTS = new Set(["gsap.min.js", "three.min.js", "three.module.js"]);

export function clearBundleCache(bundleId) {
  if (bundleId) bundleCache.delete(bundleId);
  else {
    bundleCache.clear();
    scriptCache.clear();
  }
}

export async function getVendorScript(filename) {
  if (!VENDOR_SCRIPTS.has(filename)) return "";
  if (!scriptCache.has(filename)) {
    const promise = fetch(buildApiUrl(`/api/animation-assets/${filename}`))
      .then((res) => (res.ok ? res.text() : ""))
      .catch(() => "");
    scriptCache.set(filename, promise);
  }
  return scriptCache.get(filename);
}

export function referencedVendorScripts(html) {
  if (!html) return [];
  const matches = new Set();
  const re = /\/api\/animation-assets\/([A-Za-z0-9._-]+)/g;
  let m;
  while ((m = re.exec(String(html))) !== null) {
    if (VENDOR_SCRIPTS.has(m[1])) matches.add(m[1]);
  }
  return Array.from(matches);
}

export function inlineAnimationScripts(html, scriptsMap = {}) {
  if (!html) return html;
  return String(html).replace(
    /<script\s+[^>]*src\s*=\s*(["'])(?:https?:\/\/[^"']+)?\/api\/animation-assets\/([A-Za-z0-9._-]+)\1[^>]*>\s*<\/script>/gi,
    (full, _quote, name) => {
      const code = scriptsMap[name];
      if (!code) return full;
      const safe = code.replace(/<\/script/gi, "<\\/script");
      return `<script>${safe}</script>`;
    },
  );
}

export function getBundle(bundleId) {
  if (!bundleCache.has(bundleId)) {
    const promise = request(`/api/bundles/${bundleId}`);
    promise.catch(() => bundleCache.delete(bundleId));
    bundleCache.set(bundleId, promise);
  }
  return bundleCache.get(bundleId);
}

export function prefetchBundle(bundleId) {
  if (bundleId) getBundle(bundleId).catch(() => {});
}

function jsonPost(body) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function resolveAnimationAssetUrls(html, base = getApiBaseUrl()) {
  const clean = String(base || "").trim().replace(/\/+$/, "");
  if (!html || !clean) return html;
  return String(html).replace(/\/api\/animation-assets\//g, `${clean}/api/animation-assets/`);
}

export function streamPostSse(path, body, { onDelta, onDone, onError } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let offset = 0;
    let tail = "";
    let settled = false;

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      if (err) {
        onError?.(err);
        reject(err);
      } else {
        onDone?.(data);
        resolve(data);
      }
    };

    const drain = () => {
      const text = xhr.responseText || "";
      if (text.length <= offset) return;
      const chunk = text.slice(offset);
      offset = text.length;
      const parsed = parseSseBuffer(tail + chunk);
      tail = parsed.remainder;
      for (const evt of parsed.events) {
        if (evt.type === "delta" && evt.delta) onDelta?.(evt.delta);
        else if (evt.type === "done") finish(null, evt);
        else if (evt.type === "error") finish(new Error(evt.detail || "Streaming failed"));
      }
    };

    xhr.open("POST", buildApiUrl(path), true);
    xhr.timeout = 300_000;
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("Accept", "text/event-stream");
    xhr.onprogress = drain;
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 3) drain();
    };
    xhr.onload = () => {
      drain();
      if (!settled) {
        if (xhr.status >= 200 && xhr.status < 300) {
          finish(null, {});
        } else {
          finish(new Error(xhr.statusText || `HTTP ${xhr.status}`));
        }
      }
    };
    const failTransport = (message) => {
      const err = new Error(message);
      err.isTransportError = true;
      err.sawStreamData = offset > 0;
      finish(err);
    };
    xhr.onerror = () => failTransport("Network error while streaming");
    xhr.ontimeout = () => failTransport("Streaming request timed out");
    xhr.send(JSON.stringify(body));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function recoverStreamedReply({ pollFn, extractFn, fallbackFn, maxAttempts = 40 }) {
  for (let i = 0; i < maxAttempts; i += 1) {
    await sleep(1500);
    const snapshot = await pollFn().catch(() => null);
    const result = snapshot ? extractFn(snapshot) : { found: false, pending: false };
    if (result.found) return result.payload;
    if (i === 1 && !result.pending) {
      return fallbackFn();
    }
  }
  throw new Error("Network error while streaming");
}

function recoverDmAfterStreamDrop(id, question, beforeCount) {
  return recoverStreamedReply({
    maxAttempts: 40,
    pollFn: () => request(`/api/dms/${id}`),
    extractFn: (thread) => {
      const slice = (thread?.messages || []).slice(beforeCount);
      for (let idx = slice.length - 1; idx >= 0; idx -= 1) {
        if (slice[idx]?.role === "user" && slice[idx]?.text === question) {
          const reply = slice[idx + 1];
          if (reply?.role === "assistant") {
            return {
              found: true,
              pending: false,
              payload: {
                message: {
                  question,
                  answer: reply.text,
                  usage: reply.usage,
                  created_at: reply.created_at,
                },
              },
            };
          }
          return { found: false, pending: true };
        }
      }
      return { found: false, pending: false };
    },
    fallbackFn: async () => ({
      message: await request(`/api/dms/${id}/messages`, jsonPost({ question })),
    }),
  });
}

function recoverCommentAfterStreamDrop(id, question, beforeCount) {
  return recoverStreamedReply({
    maxAttempts: 20,
    pollFn: () => request(`/api/bundles/${id}/comments`),
    extractFn: (data) => {
      const saved = (data?.comments || []).slice(beforeCount).find((c) => c?.question === question);
      return saved ? { found: true, pending: false, payload: { comment: saved } } : { found: false, pending: false };
    },
    fallbackFn: async () => ({
      comment: await request(`/api/bundles/${id}/comments`, jsonPost({ question })),
    }),
  });
}

function uploadFormData(path, form) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", buildApiUrl(path), true);
    xhr.timeout = 120_000;
    xhr.onload = () => {
      let body = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        // keep fallback detail
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body);
        return;
      }
      reject(new Error(body?.detail || xhr.statusText || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Network request failed"));
    xhr.ontimeout = () => reject(new Error("Upload timed out"));
    xhr.send(form);
  });
}

export const api = {
  feed: () => request("/api/feed"),
  skills: () => request("/api/skills"),
  library: () => request("/api/library"),
  deleteDocument: (id) => request(`/api/library/${id}`, { method: "DELETE" }),
  rebuildLibrary: () => request("/api/library/rebuild", { method: "POST" }),
  stopGeneration: () => request("/api/library/stop", { method: "POST" }),
  moreReels: (skill) => request("/api/library/more", jsonPost(skill ? { skill } : {})),
  generateTopics: (topicIds, skill) =>
    request("/api/topics/generate", jsonPost(skill ? { topic_ids: topicIds, skill } : { topic_ids: topicIds })),
  generateTopic: (id, skill) => request(`/api/topics/${id}/generate`, jsonPost(skill ? { skill } : {})),
  retryTopic: (id, skill) => request(`/api/topics/${id}/retry`, jsonPost(skill ? { skill } : {})),
  stopTopic: (id) => request(`/api/topics/${id}/stop`, { method: "POST" }),
  likeBundle: (id) => request(`/api/bundles/${id}/like`, { method: "POST" }),
  comments: (id) => request(`/api/bundles/${id}/comments`),
  ask: (id, question) => request(`/api/bundles/${id}/comments`, jsonPost({ question })),
  askStream: async (id, question, handlers) => {
    const existing = await request(`/api/bundles/${id}/comments`).catch(() => null);
    const beforeCount = existing?.comments?.length || 0;
    try {
      return await streamPostSse(`/api/bundles/${id}/comments/stream`, { question }, handlers);
    } catch (err) {
      if (!err?.isTransportError) throw err;
      if (!err.sawStreamData) {
        const comment = await request(`/api/bundles/${id}/comments`, jsonPost({ question }));
        handlers?.onDone?.({ comment });
        return { comment };
      }
      const recovered = await recoverCommentAfterStreamDrop(id, question, beforeCount);
      handlers?.onDone?.(recovered);
      return recovered;
    }
  },
  exportUrl: (id) => buildApiUrl(`/api/bundles/${id}/export`),
  audioUrl: (id, index) => buildApiUrl(`/api/bundles/${id}/scenes/${index}/audio`),
  dms: () => request("/api/dms"),
  dm: (id) => request(`/api/dms/${id}`),
  createDm: () => request("/api/dms", jsonPost({})),
  deleteDm: (id) => request(`/api/dms/${id}`, { method: "DELETE" }),
  sendDm: (id, question) => request(`/api/dms/${id}/messages`, jsonPost({ question })),
  sendDmStream: async (id, question, handlers) => {
    const existing = await request(`/api/dms/${id}`).catch(() => null);
    const beforeCount = existing?.messages?.length || 0;
    try {
      return await streamPostSse(`/api/dms/${id}/messages/stream`, { question }, handlers);
    } catch (err) {
      if (!err?.isTransportError) throw err;
      if (!err.sawStreamData) {
        const res = await request(`/api/dms/${id}/messages`, jsonPost({ question }));
        const payload = { message: res };
        handlers?.onDone?.(payload);
        return payload;
      }
      const recovered = await recoverDmAfterStreamDrop(id, question, beforeCount);
      handlers?.onDone?.(recovered);
      return recovered;
    }
  },
  pushStatus: () => request("/api/push/status"),
  registerPushToken: (token, platform, deviceName = "") =>
    request("/api/push/register", jsonPost({ token, platform, device_name: deviceName })),
  unregisterPushToken: (token) =>
    request(`/api/push/register?token=${encodeURIComponent(token)}`, { method: "DELETE" }),
  testPush: (title = "BRAINWASH", body = "Notifications active") =>
    request("/api/push/test", jsonPost({ title, body })),
  upload(pickedFiles) {
    const form = new FormData();
    for (const file of pickedFiles) {
      if (file.file) {
        form.append("files", file.file, file.name || file.file.name || "document.pdf");
      } else {
        form.append("files", {
          uri: file.uri,
          name: file.name || "document.pdf",
          type: file.mimeType || "application/octet-stream",
        });
      }
    }
    return uploadFormData("/api/library", form);
  },
  uploadUrl(url) {
    return request("/api/library/url", jsonPost({ url }));
  },
  async shareStandaloneHtml(bundleId, title) {
    const filename = slugifyFilename(title);
    const target = new File(Paths.cache, filename);
    const downloaded = await File.downloadFileAsync(
      buildApiUrl(`/api/bundles/${bundleId}/export`),
      target,
      { idempotent: true },
    );
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(downloaded.uri, {
        mimeType: "text/html",
        dialogTitle: title || "Share BRAINWASH Reel",
        UTI: "public.html",
      });
    }
    return downloaded.uri;
  },
};
