export function formatCount(value) {
  const count = Number(value) || 0;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(count);
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes ? `${minutes}:${String(rest).padStart(2, "0")}` : `${rest}s`;
}

export function statusLabel(status) {
  switch (status) {
    case "processing":
      return "Reading";
    case "generating":
      return "Generating";
    case "queued":
      return "Queued";
    case "pending":
      return "Pending";
    case "ready":
      return "Ready";
    case "failed":
      return "Failed";
    default:
      return status || "Unknown";
  }
}

export function kindLabel(kind) {
  switch (kind) {
    case "contradiction":
      return "Contradiction";
    case "recurrence":
      return "Recurrence";
    case "gap":
      return "Gap";
    case "connection":
      return "Connection";
    default:
      return kind || "Insight";
  }
}

export function usageLabel(usage) {
  if (!usage) return "";
  const input = formatCount(usage.input_tokens || 0);
  const cached = formatCount(usage.cache_read_tokens || 0);
  return `${input} tokens in · ${cached} cached`;
}

export const CONTEXT_LIMIT_TOKENS = 4_000_000;

export function computeCacheStats(library, feed = []) {
  const libraryTokens = Number(library?.curriculum_usage?.input_tokens || library?.corpus?.tokens || 0);
  const backend = library?.cache_stats;
  let inputTokens = Number(backend?.input_tokens || 0);
  let cachedTokens = Number(backend?.cache_read_tokens || 0);

  if (!inputTokens) {
    const curr = library?.curriculum_usage;
    if (curr) {
      inputTokens += Number(curr.input_tokens || 0);
      cachedTokens += Number(curr.cache_read_tokens || 0);
    }
    for (const item of feed || []) {
      if (item?.usage) {
        inputTokens += Number(item.usage.input_tokens || 0);
        cachedTokens += Number(item.usage.cache_read_tokens || 0);
      }
    }
  }

  const cachePct = inputTokens > 0 ? Math.min(100, Math.round((cachedTokens / inputTokens) * 100)) : 0;
  const contextPct = libraryTokens > 0 ? Math.min(100, Math.max(1.5, (libraryTokens / CONTEXT_LIMIT_TOKENS) * 100)) : 0;
  return {
    libraryTokens,
    contextLimit: CONTEXT_LIMIT_TOKENS,
    contextPct,
    inputTokens,
    cachedTokens,
    cachePct,
  };
}

export function formatContextFlex(library, feed = []) {
  const stats = computeCacheStats(library, feed);
  const libLabel = formatCount(stats.libraryTokens);
  const base = `${libLabel} / 4.0M tokens · 0 RAG`;
  return stats.inputTokens > 0 ? `${base} · ${stats.cachePct}% KV-cached` : base;
}

export function collectInsights(feed = []) {
  const insights = [];
  for (const item of feed || []) {
    for (const fc of item.faux_comments || []) {
      insights.push({
        bundleId: item.bundle_id,
        reelTitle: item.title,
        chapterRef: item.chapter_ref || "Library",
        skill: item.skill,
        author: fc.author,
        kind: fc.kind || "connection",
        text: fc.text,
        receipts: fc.receipts || [],
      });
    }
  }
  return insights;
}

export function titleCase(value) {
  return String(value || "")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function slugifyFilename(title, fallback = "brainwash-reel") {
  const slug = String(title || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || fallback}.html`;
}
