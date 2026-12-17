async function request(path, options = {}) {
  const response = await fetch(path, options);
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

export const api = {
  feed: () => request("/api/feed"),
  skills: () => request("/api/skills"),
  library: () => request("/api/library"),
  deleteDocument: (id) => request(`/api/library/${id}`, { method: "DELETE" }),
  rebuildLibrary: () => request("/api/library/rebuild", { method: "POST" }),
  moreReels: () => request("/api/library/more", { method: "POST" }),
  generateTopic: (id) => request(`/api/topics/${id}/generate`, { method: "POST" }),
  retryTopic: (id) => request(`/api/topics/${id}/retry`, { method: "POST" }),
  likeBundle: (id) => request(`/api/bundles/${id}/like`, { method: "POST" }),
  comments: (id) => request(`/api/bundles/${id}/comments`),
  ask: (id, question) => request(`/api/bundles/${id}/comments`, jsonPost({ question })),
  exportUrl: (id) => `/api/bundles/${id}/export`,
  audioUrl: (id, index) => `/api/bundles/${id}/scenes/${index}/audio`,
  dms: () => request("/api/dms"),
  dm: (id) => request(`/api/dms/${id}`),
  createDm: () => request("/api/dms", jsonPost({})),
  deleteDm: (id) => request(`/api/dms/${id}`, { method: "DELETE" }),
  sendDm: (id, question) => request(`/api/dms/${id}/messages`, jsonPost({ question })),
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
  const source = new EventSource("/api/events");
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data));
    } catch {
      // ignore malformed events
    }
  };
  return () => source.close();
}
