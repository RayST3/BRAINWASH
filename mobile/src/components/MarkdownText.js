import { Linking, StyleSheet, Text, View } from "react-native";
import { COLORS, FONTS } from "../theme";

const INLINE_SOURCE = String.raw`(\*\*[^*]+\*\*|` + "`[^`]+`" + String.raw`|\*[^*\n]+\*|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))`;

function renderInline(text, baseStyle, keyPrefix = "in") {
  const nodes = [];
  const re = new RegExp(INLINE_SOURCE, "g");
  let last = 0;
  let idx = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.bold]}>
          {renderInline(token.slice(2, -2), baseStyle, key)}
        </Text>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.inlineCode]}>
          {token.slice(1, -1)}
        </Text>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <Text key={key} style={[baseStyle, styles.italic]}>
          {renderInline(token.slice(1, -1), baseStyle, key)}
        </Text>,
      );
    } else if (token.startsWith("[")) {
      const closeBracket = token.indexOf("]");
      const label = token.slice(1, closeBracket);
      const href = match[2];
      nodes.push(
        <Text
          key={key}
          style={[baseStyle, styles.link]}
          onPress={() => href && Linking.openURL(href).catch(() => {})}
        >
          {label}
        </Text>,
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export default function MarkdownText({ text = "", style }) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  const baseTextStyle = [styles.body, style];

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(
        <View key={`b-${blocks.length}`} style={styles.codeBlock}>
          <Text style={styles.codeText}>{codeLines.join("\n")}</Text>
        </View>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push(
        <Text key={`b-${blocks.length}`} style={[styles.heading, heading[1].length <= 2 && styles.headingLg]}>
          {renderInline(heading[2], styles.heading, `h-${blocks.length}`)}
        </Text>,
      );
      i += 1;
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      while (i < lines.length && (/^\s*[-*•]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
        const cleaned = lines[i].replace(/^\s*(?:[-*•]|\d+\.)\s+/, "");
        const prefix = lines[i].match(/^\s*(\d+\.)\s+/) ? lines[i].match(/^\s*(\d+\.)\s+/)[1] : "•";
        blocks.push(
          <View key={`b-${blocks.length}`} style={styles.listRow}>
            <Text style={styles.bullet}>{prefix}</Text>
            <Text style={[baseTextStyle, styles.listText]}>
              {renderInline(cleaned, baseTextStyle, `li-${blocks.length}`)}
            </Text>
          </View>,
        );
        i += 1;
      }
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <View key={`b-${blocks.length}`} style={styles.quote}>
          <Text style={[baseTextStyle, styles.quoteText]}>
            {renderInline(quoteLines.join(" "), baseTextStyle, `q-${blocks.length}`)}
          </Text>
        </View>,
      );
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*(?:[-*•]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <Text key={`b-${blocks.length}`} style={baseTextStyle}>
        {renderInline(paraLines.join(" "), baseTextStyle, `p-${blocks.length}`)}
      </Text>,
    );
  }

  return <View style={styles.wrap}>{blocks}</View>;
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  body: { color: COLORS.text, fontFamily: FONTS.regular, fontSize: 13.5, lineHeight: 19 },
  bold: { fontFamily: FONTS.bold, color: COLORS.accent },
  italic: { fontStyle: "italic" },
  inlineCode: { fontFamily: "monospace", backgroundColor: "rgba(255,255,255,0.1)", color: COLORS.accent, fontSize: 12 },
  link: { color: COLORS.cyan, textDecorationLine: "underline" },
  heading: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 14, marginTop: 2 },
  headingLg: { fontSize: 15.5 },
  codeBlock: { backgroundColor: COLORS.bg, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, padding: 10 },
  codeText: { fontFamily: "monospace", fontSize: 12, color: COLORS.text },
  listRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingLeft: 2 },
  bullet: { color: COLORS.muted, fontFamily: FONTS.bold, fontSize: 13.5, lineHeight: 19 },
  listText: { flex: 1 },
  quote: { borderLeftWidth: 2, borderLeftColor: COLORS.borderStrong, paddingLeft: 10 },
  quoteText: { color: COLORS.muted },
});
