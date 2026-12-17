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

export function titleCase(value) {
  return String(value || "")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
