export const COLORS = {
  bg: "#000000",
  panel: "#09090B",
  panel2: "#121215",
  border: "rgba(244, 244, 246, 0.08)",
  borderStrong: "rgba(244, 244, 246, 0.16)",
  text: "#F4F4F6",
  secondary: "#A1A1AA",
  muted: "#71717A",
  accent: "#F4F4F6",
  accentText: "#09090B",
  ok: "#4ADE80",
  bad: "#E57373",
  warn: "#EAB308",
  cyan: "#93C5FD",
  scrim: "rgba(0, 0, 0, 0.78)",
};

export const FONTS = {
  regular: "Metropolis-Regular",
  medium: "Metropolis-Medium",
  semibold: "Metropolis-SemiBold",
  bold: "Metropolis-SemiBold",
  extrabold: "Metropolis-SemiBold",
};

export function kindColors(kind) {
  switch (kind) {
    case "contradiction":
      return { bg: "#09090B", border: "rgba(229, 115, 115, 0.35)", text: "#FCA5A5" };
    case "gap":
      return { bg: "#09090B", border: "rgba(234, 179, 8, 0.35)", text: "#FDE047" };
    case "recurrence":
      return { bg: "#09090B", border: "rgba(244, 244, 246, 0.18)", text: "#F4F4F6" };
    case "connection":
      return { bg: "#09090B", border: "rgba(74, 222, 128, 0.35)", text: "#86EFAC" };
    default:
      return { bg: "#09090B", border: "rgba(244, 244, 246, 0.08)", text: "#A1A1AA" };
  }
}

export function statusColors(status) {
  switch (status) {
    case "ready":
      return { bg: "rgba(74, 222, 128, 0.12)", text: "#4ADE80" };
    case "processing":
      return { bg: "rgba(244, 244, 246, 0.10)", text: "#F4F4F6" };
    case "generating":
      return { bg: "rgba(147, 197, 253, 0.12)", text: "#93C5FD" };
    case "queued":
      return { bg: "rgba(234, 179, 8, 0.12)", text: "#FDE047" };
    case "failed":
      return { bg: "rgba(229, 115, 115, 0.12)", text: "#FCA5A5" };
    default:
      return { bg: "#121215", text: "#71717A" };
  }
}
