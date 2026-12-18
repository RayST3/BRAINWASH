import { AppState } from "react-native";
import { buildApiUrl } from "./config";

/**
 * Pure incremental SSE frame parser tested independently of React Native networking.
 * Returns { events, remainder } from a chunk slice + buffered tail.
 */
export function parseSseBuffer(buffer) {
  const normalized = String(buffer || "").replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const events = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) continue;
    try {
      events.push(JSON.parse(dataLines.join("\n")));
    } catch {
      // ignore malformed partial frames
    }
  }
  return { events, remainder };
}

/**
 * Subscribe to FastAPI `/api/events` over chunked XHR (works in Expo Go with zero native modules)
 * with automatic exponential-backoff reconnects and foreground AppState awareness.
 */
export function subscribeEvents(onEvent, { getUrl = () => buildApiUrl("/api/events") } = {}) {
  let closed = false;
  let xhr = null;
  let retryTimer = null;
  let retryDelay = 1500;
  let active = true;

  const stopStream = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (xhr) {
      try {
        xhr.abort();
      } catch {
        // ignore abort errors
      }
      xhr = null;
    }
  };

  const connect = () => {
    if (closed || !active) return;
    stopStream();

    let offset = 0;
    let tail = "";
    const req = new XMLHttpRequest();
    xhr = req;
    req.open("GET", getUrl(), true);
    req.timeout = 300_000;
    req.setRequestHeader("Accept", "text/event-stream");
    req.setRequestHeader("Cache-Control", "no-cache");

    const drain = () => {
      const text = req.responseText || "";
      if (text.length <= offset) return;
      const chunk = text.slice(offset);
      offset = text.length;
      const parsed = parseSseBuffer(tail + chunk);
      tail = parsed.remainder;
      for (const evt of parsed.events) {
        retryDelay = 1500;
        onEvent?.(evt);
      }
    };

    req.onprogress = drain;
    req.onreadystatechange = () => {
      if (req.readyState === 3) drain();
    };
    const scheduleReconnect = () => {
      if (closed || !active || xhr !== req) return;
      xhr = null;
      const wait = retryDelay;
      retryDelay = Math.min(10000, Math.round(retryDelay * 1.6));
      retryTimer = setTimeout(connect, wait);
    };
    req.onerror = scheduleReconnect;
    req.onloadend = scheduleReconnect;
    req.send();
  };

  const sub = AppState.addEventListener("change", (nextState) => {
    active = nextState === "active";
    if (active && !closed) {
      retryDelay = 1500;
      connect();
    } else if (!active) {
      stopStream();
    }
  });

  connect();

  return () => {
    closed = true;
    sub?.remove?.();
    stopStream();
  };
}
