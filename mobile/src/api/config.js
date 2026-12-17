import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "savant.apiBaseUrl";

export function normalizeBaseUrl(raw = "") {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) return `http://${trimmed}`;
  return trimmed;
}

export function getDefaultApiUrl() {
  const envUrl = typeof process !== "undefined" ? process.env?.EXPO_PUBLIC_API_URL : "";
  return normalizeBaseUrl(envUrl || "http://127.0.0.1:8000");
}

let activeBaseUrl = getDefaultApiUrl();

export function getApiBaseUrl() {
  return activeBaseUrl;
}

export function setApiBaseUrlInMemory(url) {
  const clean = normalizeBaseUrl(url);
  if (clean) activeBaseUrl = clean;
  return activeBaseUrl;
}

export async function loadSavedApiBaseUrl() {
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY);
    if (saved) {
      activeBaseUrl = normalizeBaseUrl(saved) || getDefaultApiUrl();
    }
  } catch {
    // ignore storage errors on startup
  }
  return activeBaseUrl;
}

export async function saveApiBaseUrl(url) {
  const clean = normalizeBaseUrl(url) || getDefaultApiUrl();
  activeBaseUrl = clean;
  try {
    await AsyncStorage.setItem(STORAGE_KEY, clean);
  } catch {
    // ignore storage write failures
  }
  return clean;
}

export async function resetApiBaseUrl() {
  activeBaseUrl = getDefaultApiUrl();
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
  return activeBaseUrl;
}

export function buildApiUrl(path, base = activeBaseUrl) {
  if (/^https?:\/\//i.test(path)) return path;
  const cleanBase = normalizeBaseUrl(base || getDefaultApiUrl());
  return `${cleanBase}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function pingHealth(url = activeBaseUrl) {
  const target = buildApiUrl("/api/health", url);
  const started = Date.now();
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const res = await fetch(target, { signal: controller?.signal });
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    if (!res.ok || !data?.ok) {
      throw new Error(data?.detail || raw.trim() || `HTTP ${res.status}`);
    }
    return { ok: true, latencyMs: Math.max(1, Date.now() - started), url: normalizeBaseUrl(url) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
