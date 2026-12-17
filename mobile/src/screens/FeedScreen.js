import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { prefetchBundle } from "../api/client";
import ReelCard from "../components/ReelCard";
import { COLORS, FONTS } from "../theme";

export default function FeedScreen({
  items,
  library,
  progress = {},
  loading,
  muted,
  tabFocused = true,
  focusBundleId,
  onFocused,
  hasMoreTopics,
  onMoreReels,
  onToggleMuted,
  onOpenLibrary,
  onUpload,
}) {
  const [viewportH, setViewportH] = useState(0);
  const [activeId, setActiveId] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const listRef = useRef(null);

  useEffect(() => {
    if (!items.length) return;
    setActiveId((current) =>
      current && items.some((item) => item.bundle_id === current) ? current : items[0].bundle_id,
    );
  }, [items]);

  useEffect(() => {
    if (!focusBundleId || !items.length) return;
    const idx = items.findIndex((item) => item.bundle_id === focusBundleId);
    if (idx >= 0) {
      setActiveId(focusBundleId);
      try {
        listRef.current?.scrollToIndex?.({ index: idx, animated: false });
      } catch {
        // ignore if list hasn't measured yet
      }
      onFocused?.();
    }
  }, [focusBundleId, items, onFocused]);

  useEffect(() => {
    const idx = items.findIndex((item) => item.bundle_id === activeId);
    if (idx >= 0 && items[idx + 1]) prefetchBundle(items[idx + 1].bundle_id);
  }, [activeId, items]);

  const onViewableItemsChanged = useRef(({ viewableItems }) => {
    const first = viewableItems?.find((entry) => entry.isViewable && entry.item?.bundle_id);
    if (first) setActiveId(first.item.bundle_id);
  }).current;

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;

  const triggerMore = useCallback(async () => {
    if (loadingMore || !onMoreReels) return;
    setLoadingMore(true);
    try {
      await onMoreReels();
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, onMoreReels]);

  const renderFooter = () => {
    if (!hasMoreTopics || !viewportH) return null;
    return (
      <View style={[styles.moreSlide, { height: viewportH }]}>
        <Text style={styles.emptyTitle}>More topics in your library</Text>
        <Text style={styles.emptyCopy}>
          Savant still holds your entire uploaded book in context (0 RAG). Ready to generate the next 4 reels.
        </Text>
        <Pressable
          style={[styles.primaryBtn, loadingMore && styles.disabled]}
          onPress={triggerMore}
          disabled={loadingMore}
        >
          <Text style={styles.primaryBtnText}>
            {loadingMore ? "Scheduling next 4 reels..." : "Generate next 4 reels"}
          </Text>
        </Pressable>
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.accent} size="large" />
      </View>
    );
  }

  if (!items.length) {
    const isWorking = library?.status === "processing" || library?.status === "generating";
    if (isWorking) {
      return (
        <View style={styles.center}>
          <ActivityIndicator color={COLORS.accent} size="small" style={{ marginBottom: 14 }} />
          <Text style={styles.emptyTitle}>Savant is reading your library</Text>
          <Text style={styles.emptyCopy}>
            {progress?.stage || "Mapping topics across your entire book (0 RAG)..."}
          </Text>
          {Boolean(progress?.detail) && <Text style={styles.detail}>{progress.detail}</Text>}
          {onOpenLibrary && (
            <Pressable style={styles.primaryBtn} onPress={onOpenLibrary}>
              <Text style={styles.primaryBtnText}>Watch live progress</Text>
            </Pressable>
          )}
        </View>
      );
    }
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>Your feed is empty</Text>
        <Text style={styles.emptyCopy}>
          Upload textbooks, slides, or notes—Savant holds your entire library in memory and turns topics into entertaining reels.
        </Text>
        <Pressable style={styles.primaryBtn} onPress={onUpload}>
          <Text style={styles.primaryBtnText}>Upload documents</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View
      style={styles.feed}
      onLayout={(event) => {
        const h = Math.round(event.nativeEvent.layout.height);
        if (h > 0 && h !== viewportH) setViewportH(h);
      }}
    >
      {viewportH > 0 && (
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(item) => item.bundle_id}
          renderItem={({ item }) => (
            <ReelCard
              item={item}
              height={viewportH}
              active={tabFocused && item.bundle_id === activeId}
              muted={muted}
              onToggleMuted={onToggleMuted}
            />
          )}
          ListFooterComponent={renderFooter}
          pagingEnabled
          snapToInterval={viewportH}
          snapToAlignment="start"
          decelerationRate="fast"
          disableIntervalMomentum
          showsVerticalScrollIndicator={false}
          windowSize={3}
          maxToRenderPerBatch={2}
          initialNumToRender={2}
          getItemLayout={(_, index) => ({ length: viewportH, offset: viewportH * index, index })}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  feed: { flex: 1, backgroundColor: COLORS.bg },
  center: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 12,
  },
  moreSlide: {
    width: "100%",
    backgroundColor: COLORS.bg,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 14,
  },
  emptyTitle: { color: COLORS.accent, fontFamily: FONTS.extrabold, fontSize: 22, textAlign: "center" },
  emptyCopy: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 14, lineHeight: 20, textAlign: "center", maxWidth: 320 },
  detail: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12, textAlign: "center" },
  primaryBtn: {
    marginTop: 6,
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 18,
    paddingVertical: 13,
  },
  primaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 14 },
  disabled: { opacity: 0.45 },
});
