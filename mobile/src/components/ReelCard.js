import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { api, getBundle } from "../api/client";
import { COLORS, FONTS, kindColors } from "../theme";
import { formatCount, kindLabel, titleCase, usageLabel } from "../utils";
import CommentsSheet from "./CommentsSheet";
import Icon from "./Icons";
import ScenePlayer from "./ScenePlayer";

export default function ReelCard({ item, height, active, muted, onToggleMuted }) {
  const [bundle, setBundle] = useState(null);
  const [error, setError] = useState("");
  const [liked, setLiked] = useState(Boolean(item.likes));
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState(item.comment_count || 0);
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [exportState, setExportState] = useState("idle");

  useEffect(() => {
    let cancelled = false;
    getBundle(item.bundle_id)
      .then((data) => {
        if (cancelled) return;
        setBundle(data);
        setCommentCount((data.faux_comments || []).length + (data.comments || []).length);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [item.bundle_id]);

  const toggleLike = async () => {
    setLiked((v) => !v);
    try {
      const res = await api.likeBundle(item.bundle_id);
      setLiked(Boolean(res.liked));
    } catch {
      setLiked((v) => !v);
    }
  };

  const shareReel = async () => {
    if (exportState === "busy") return;
    setExportState("busy");
    try {
      await api.shareStandaloneHtml(item.bundle_id, bundle?.title || item.title);
      setExportState("done");
      setTimeout(() => setExportState("idle"), 2000);
    } catch {
      setExportState("idle");
    }
  };

  if (error) {
    return (
      <View style={[styles.reel, styles.center, { height }]}>
        <Text style={styles.error}>{error}</Text>
      </View>
    );
  }

  if (!bundle) {
    return (
      <View style={[styles.reel, styles.center, { height }]}>
        <ActivityIndicator color={COLORS.accent} size="large" />
      </View>
    );
  }

  const fauxComments = bundle.faux_comments || [];

  return (
    <View style={[styles.reel, { height }]}>
      <ScenePlayer
        bundle={bundle}
        bundleId={item.bundle_id}
        active={active && !commentsOpen && !receiptsOpen}
        muted={muted}
      />

      <View pointerEvents="none" style={styles.topMeta}>
        <View style={styles.chapterBadge}>
          <Text style={styles.chapterBadgeText}>{bundle.chapter_ref || "Topic"}</Text>
        </View>
        {Boolean(bundle.skill) && (
          <Text style={styles.metaChip} numberOfLines={1}>
            {titleCase(bundle.skill)}
          </Text>
        )}
        {Boolean(bundle.voice) && (
          <Text style={styles.metaChip} numberOfLines={1}>
            {titleCase(bundle.voice.replace(/_/g, "-"))}
          </Text>
        )}
        <Text style={styles.metaChip} numberOfLines={1}>
          {bundle.library_title}
        </Text>
      </View>

      <View pointerEvents="none" style={styles.titleBlock}>
        <Text style={styles.title} numberOfLines={2}>
          {bundle.title}
        </Text>
        <Text style={styles.scaleLine}>
          {formatCount(bundle.library_tokens)} tokens · {bundle.library_sources} sources · 0 RAG
        </Text>
      </View>

      <View style={styles.rail}>
        <Pressable style={styles.railBtn} onPress={toggleLike} accessibilityLabel="Like reel">
          <View style={[styles.railIconBox, liked && styles.railIconLiked]}>
            <Icon name="check" size={20} color={liked ? COLORS.ok : COLORS.text} filled={liked} />
          </View>
          <Text style={styles.railLabel}>{liked ? 1 : 0}</Text>
        </Pressable>

        <Pressable style={styles.railBtn} onPress={() => setCommentsOpen(true)} accessibilityLabel="Comments">
          <View style={styles.railIconBox}>
            <Icon name="comment" size={20} color={COLORS.text} />
          </View>
          <Text style={styles.railLabel}>{commentCount}</Text>
        </Pressable>

        <Pressable style={styles.railBtn} onPress={onToggleMuted} accessibilityLabel="Toggle audio">
          <View style={styles.railIconBox}>
            <Icon name={muted ? "mute" : "volume"} size={20} color={COLORS.text} />
          </View>
          <Text style={styles.railLabel}>{muted ? "Off" : "On"}</Text>
        </Pressable>

        <Pressable
          style={styles.railBtn}
          onPress={() => setReceiptsOpen(true)}
          accessibilityLabel="Lesson Notes and Receipts"
        >
          <View style={styles.railIconBox}>
            <Icon name="doc" size={20} color={COLORS.text} />
          </View>
          <Text style={styles.railLabel}>{fauxComments.length}</Text>
        </Pressable>

        <Pressable style={styles.railBtn} onPress={shareReel} accessibilityLabel="Export standalone HTML reel">
          <View style={[styles.railIconBox, exportState === "done" && styles.railIconLiked]}>
            <Icon name="share" size={20} color={exportState === "done" ? COLORS.ok : COLORS.text} />
          </View>
          <Text style={styles.railLabel}>
            {exportState === "done" ? "Saved" : exportState === "busy" ? "..." : "Share"}
          </Text>
        </Pressable>
      </View>

      <Modal
        visible={receiptsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setReceiptsOpen(false)}
      >
        <View style={styles.receiptBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setReceiptsOpen(false)} />
          <View style={styles.receiptsPanel}>
            <View style={styles.receiptsHeader}>
              <Text style={styles.receiptsTitle}>LESSON NOTES &amp; RECEIPTS</Text>
              <Pressable style={styles.closeBtn} onPress={() => setReceiptsOpen(false)}>
                <Text style={styles.closeText}>x</Text>
              </Pressable>
            </View>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {Boolean(bundle.concept_summary) && (
                <Text style={styles.summaryText}>{bundle.concept_summary}</Text>
              )}
              {fauxComments.flatMap((comment, ci) =>
                (comment.receipts || []).map((receipt, ri) => {
                  const badge = kindColors(comment.kind);
                  return (
                    <View key={`${ci}-${ri}`} style={styles.receiptItem}>
                      <View style={styles.receiptTop}>
                        <View style={[styles.kindBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                          <Text style={[styles.kindBadgeText, { color: badge.text }]}>{kindLabel(comment.kind)}</Text>
                        </View>
                        <Text style={styles.receiptSrc}>
                          {receipt.source} · {receipt.location}
                        </Text>
                      </View>
                      <Text style={styles.receiptQuote}>“{receipt.quote}”</Text>
                    </View>
                  );
                }),
              )}
              {Boolean(bundle.usage) && <Text style={styles.usageLine}>{usageLabel(bundle.usage)}</Text>}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <CommentsSheet
        bundleId={item.bundle_id}
        visible={commentsOpen}
        onClose={() => setCommentsOpen(false)}
        onCountChange={setCommentCount}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  reel: {
    width: "100%",
    backgroundColor: COLORS.bg,
    position: "relative",
    overflow: "hidden",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 14, textAlign: "center" },
  topMeta: {
    position: "absolute",
    top: 22,
    left: 14,
    right: 76,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    zIndex: 4,
  },
  chapterBadge: {
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  chapterBadgeText: {
    color: COLORS.secondary,
    fontFamily: FONTS.medium,
    fontSize: 11,
  },
  metaChip: {
    color: COLORS.secondary,
    fontFamily: FONTS.regular,
    fontSize: 12,
    flexShrink: 1,
  },
  titleBlock: {
    position: "absolute",
    top: 56,
    left: 16,
    right: 76,
    zIndex: 4,
    gap: 4,
  },
  title: {
    color: COLORS.accent,
    fontFamily: FONTS.semibold,
    fontSize: 18,
    lineHeight: 22,
  },
  scaleLine: {
    color: COLORS.muted,
    fontFamily: "monospace",
    fontVariant: ["tabular-nums"],
    fontSize: 11,
  },
  rail: {
    position: "absolute",
    right: 12,
    bottom: 24,
    alignItems: "center",
    gap: 16,
    zIndex: 6,
  },
  railBtn: {
    alignItems: "center",
    gap: 4,
  },
  railIconBox: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  railIconLiked: {
    borderColor: "rgba(74, 222, 128, 0.45)",
    backgroundColor: "rgba(74, 222, 128, 0.12)",
  },
  railLabel: {
    color: COLORS.secondary,
    fontFamily: FONTS.medium,
    fontVariant: ["tabular-nums"],
    fontSize: 11,
  },
  receiptBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.78)",
    justifyContent: "flex-end",
    padding: 12,
  },
  receiptsPanel: {
    maxHeight: "65%",
    backgroundColor: COLORS.panel,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    padding: 16,
    gap: 10,
  },
  receiptsHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  receiptsTitle: { color: COLORS.secondary, fontFamily: FONTS.medium, fontSize: 13 },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel2,
    alignItems: "center",
    justifyContent: "center",
  },
  closeText: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 13 },
  summaryText: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13, lineHeight: 19 },
  receiptItem: { gap: 5, paddingTop: 6, borderTopWidth: 1, borderTopColor: COLORS.border },
  receiptTop: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  kindBadge: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  kindBadgeText: { fontFamily: FONTS.medium, fontSize: 11 },
  receiptSrc: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11.5, flexShrink: 1 },
  receiptQuote: {
    borderLeftWidth: 2,
    borderLeftColor: COLORS.borderStrong,
    paddingLeft: 10,
    color: COLORS.text,
    fontFamily: FONTS.regular,
    fontSize: 12.5,
    lineHeight: 18,
  },
  usageLine: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11.5, marginTop: 4 },
});
