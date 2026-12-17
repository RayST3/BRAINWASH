export function normalizeApiBase(raw = "") {
  return String(raw || "").trim().replace(/\/+$/, "");
}

const API_BASE = normalizeApiBase(import.meta.env?.VITE_API_BASE_URL || "");

export function apiUrl(path, base = API_BASE) {
  const cleanBase = normalizeApiBase(base);
  if (!cleanBase) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${cleanBase}${path.startsWith("/") ? path : `/${path}`}`;
}

export function resolveAnimationAssetUrls(html, base = API_BASE) {
  const cleanBase = normalizeApiBase(base);
  if (!html || !cleanBase) return html;
  return String(html).replace(
    /\/api\/animation-assets\//g,
    `${cleanBase}/api/animation-assets/`,
  );
}

async function request(path, options = {}) {
  const response = await fetch(apiUrl(path), options);
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).detail || detail;
    } catch {
      // keep the status text
    }
    throw new Error(detail);
  }
  if (response.status === 204) return null;
  return response.json();
}

const bundleCache = new Map();

export function clearBundleCache(bundleId) {
  if (bundleId) bundleCache.delete(bundleId);
  else bundleCache.clear();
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

export async function streamPostSse(path, body, { onDelta, onDone } = {}) {
  const response = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).detail || detail;
    } catch {
      // keep status text
    }
    throw new Error(detail);
  }
  const reader = response.body?.getReader?.();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let buffer = "";
  let finalData = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      if (!block.trim()) continue;
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const evt = JSON.parse(line.slice(5).trimStart());
          if (evt.type === "delta" && evt.delta) onDelta?.(evt.delta);
          else if (evt.type === "done") {
            finalData = evt;
            onDone?.(evt);
          } else if (evt.type === "error") {
            throw new Error(evt.detail || "Streaming failed");
          }
        } catch (err) {
          if (err?.message && !err.message.includes("JSON")) throw err;
        }
      }
    }
  }
  return finalData;
}

export const api = {
  feed: () => request("/api/feed"),
  skills: () => request("/api/skills"),
  library: () => request("/api/library"),
  deleteDocument: (id) => request(`/api/library/${id}`, { method: "DELETE" }),
  rebuildLibrary: () => request("/api/library/rebuild", { method: "POST" }),
  moreReels: (skill) => request("/api/library/more", jsonPost(skill ? { skill } : {})),
  generateTopic: (id, skill) => request(`/api/topics/${id}/generate`, jsonPost(skill ? { skill } : {})),
  retryTopic: (id, skill) => request(`/api/topics/${id}/retry`, jsonPost(skill ? { skill } : {})),
  likeBundle: (id) => request(`/api/bundles/${id}/like`, { method: "POST" }),
  comments: (id) => request(`/api/bundles/${id}/comments`),
  ask: (id, question) => request(`/api/bundles/${id}/comments`, jsonPost({ question })),
  askStream: (id, question, handlers) =>
    streamPostSse(`/api/bundles/${id}/comments/stream`, { question }, handlers),
  exportUrl: (id) => apiUrl(`/api/bundles/${id}/export`),
  audioUrl: (id, index) => apiUrl(`/api/bundles/${id}/scenes/${index}/audio`),
  dms: () => request("/api/dms"),
  dm: (id) => request(`/api/dms/${id}`),
  createDm: () => request("/api/dms", jsonPost({})),
  deleteDm: (id) => request(`/api/dms/${id}`, { method: "DELETE" }),
  sendDm: (id, question) => request(`/api/dms/${id}/messages`, jsonPost({ question })),
  sendDmStream: (id, question, handlers) =>
    streamPostSse(`/api/dms/${id}/messages/stream`, { question }, handlers),
  upload(files) {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return request("/api/library", { method: "POST", body: form });
  },
  uploadUrl(url) {
    return request("/api/library/url", jsonPost({ url }));
  },
};

export function subscribeEvents(onEvent) {
  const source = new EventSource(apiUrl("/api/events"));
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data));
    } catch {
      // ignore malformed events
    }
  };
  return () => source.close();
}
