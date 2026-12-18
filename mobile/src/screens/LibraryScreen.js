import { useEffect, useState } from "react";
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { api } from "../api/client";
import Icon from "../components/Icons";
import { COLORS, FONTS, kindColors, statusColors } from "../theme";
import {
  collectInsights,
  computeCacheStats,
  formatContextFlex,
  formatCount,
  formatDuration,
  kindLabel,
  statusLabel,
  titleCase,
} from "../utils";

const PIPELINE_STEPS = [
  { id: "prepare", label: "Ingest" },
  { id: "curriculum", label: "Read Book" },
  { id: "script", label: "Script & TTS" },
  { id: "animate", label: "Animate & Verify" },
];

const INSIGHT_KINDS = ["all", "contradiction", "gap", "recurrence", "connection"];

function activeStepIndex(status, phase, reelStages) {
  if (status === "processing") return phase === "curriculum" ? 1 : 0;
  const steps = Object.values(reelStages || {}).map((item) => item?.step);
  if (steps.some((s) => s === "html" || s === "verify")) return 3;
  return 2;
}

function megabytes(bytes) {
  return `${((Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

function docLabel(doc) {
  return doc.kind_type === "text" ? `${formatCount(doc.tokens)} tokens` : megabytes(doc.bytes);
}

function libraryMeter(library) {
  if (!library) return "0 tokens";
  const actual = library.curriculum_usage?.input_tokens;
  if (actual) return `${formatCount(actual)} tokens (Savant usage)`;
  const corpus = library.corpus || {};
  const parts = [];
  if (corpus.tokens) parts.push(`~${formatCount(corpus.tokens)} text tokens`);
  if (corpus.files) parts.push(`${corpus.files} docs`);
  if (corpus.images) parts.push(`${corpus.images} images`);
  if (!parts.length) parts.push("0 tokens");
  return parts.join(" · ");
}

export default function LibraryScreen({
  library,
  feed = [],
  skills = [],
  progress = {},
  startedAt = 0,
  reelStages = {},
  onRefresh,
  onJumpToReel,
  onUpload,
}) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [section, setSection] = useState("overview");
  const [insightKind, setInsightKind] = useState("all");
  const [expandedId, setExpandedId] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [stylePickerTarget, setStylePickerTarget] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isWorking = library?.status === "processing" || library?.status === "generating";

  useEffect(() => {
    if (!isWorking) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isWorking]);

  const parsedServerStart = library?.started_at ? Date.parse(library.started_at) : NaN;
  const effectiveStart = startedAt || (Number.isFinite(parsedServerStart) ? parsedServerStart : 0);
  const elapsedSec = isWorking && effectiveStart ? Math.max(0, Math.floor((nowMs - effectiveStart) / 1000)) : 0;

  const act = async (id, action) => {
    setBusyId(id);
    setError("");
    try {
      await action();
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  };

  const confirmDeleteDoc = (doc) => {
    const run = () => act(doc.id, () => api.deleteDocument(doc.id));
    if (Platform.OS === "web") {
      if (typeof window === "undefined" || window.confirm(`Remove "${doc.filename}" from your library?`)) {
        run();
      }
      return;
    }
    Alert.alert("Remove document?", `Remove "${doc.filename}" from your library?`, [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: run },
    ]);
  };

  const toggleSelected = (topicId) => {
    setSelectedIds((prev) => (prev.includes(topicId) ? prev.filter((id) => id !== topicId) : [...prev, topicId]));
  };

  const runStyleChoice = (target, skillId) => {
    setStylePickerTarget(null);
    setExpandedId("");
    if (target.mode === "batch") {
      act("more", () => api.moreReels(skillId));
    } else if (target.mode === "selected") {
      const ids = [...target.topicIds];
      act("selected", async () => {
        await api.generateTopics(ids, skillId);
        setSelectMode(false);
        setSelectedIds([]);
      });
    } else if (target.mode === "retry") {
      act(target.topicId, () => api.retryTopic(target.topicId, skillId));
    } else {
      act(target.topicId, () => api.generateTopic(target.topicId, skillId));
    }
  };

  const docs = library?.documents || [];
  const topics = library?.topics || [];
  const pendingCount = topics.filter((topic) => topic.status === "pending").length;
  const stats = computeCacheStats(library, feed);
  const insights = collectInsights(feed);
  const flaggedInsights = insights.filter((i) => i.kind === "contradiction" || i.kind === "gap");
  const contradictionCount = insights.filter((i) => i.kind === "contradiction").length;
  const gapCount = insights.filter((i) => i.kind === "gap").length;
  const visibleInsights =
    section === "flagged"
      ? flaggedInsights
      : insightKind === "all"
        ? insights
        : insights.filter((i) => i.kind === insightKind);
  const stepIdx = activeStepIndex(library?.status, progress?.phase, reelStages);
  const queuedTopics = topics.filter((t) => t.status === "queued" || t.status === "generating");
  const readyTopics = topics.filter((t) => t.status === "ready");
  const batchTotal = readyTopics.length + queuedTopics.length;
  const batchPct = batchTotal > 0 ? Math.max(8, Math.round((readyTopics.length / batchTotal) * 100)) : 0;
  const headline =
    progress?.stage ||
    (library?.status === "processing"
      ? "SubQ Savant is reading your entire library in memory..."
      : `Generating reels (${readyTopics.length} of ${batchTotal} ready)...`);

  const libStatusColors = statusColors(library?.status || "idle");

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <Text style={styles.h1}>Library</Text>
        <Pressable style={styles.iconBtn} onPress={onUpload} accessibilityLabel="Add documents">
          <Icon name="plus" size={18} color={COLORS.text} />
        </Pressable>
      </View>

      {(docs.length > 0 || insights.length > 0) && (
        <View style={styles.tabs}>
          <Pressable
            style={[styles.tabPill, section === "overview" && styles.tabPillActive]}
            onPress={() => setSection("overview")}
          >
            <Text style={[styles.tabPillText, section === "overview" && styles.tabPillTextActive]}>
              Reels ({feed.length})
            </Text>
          </Pressable>
          <Pressable
            style={[styles.tabPill, section === "flagged" && styles.tabPillActive]}
            onPress={() => setSection("flagged")}
          >
            <Text style={[styles.tabPillText, section === "flagged" && styles.tabPillTextActive]}>
              Contradictions &amp; Gaps ({flaggedInsights.length})
            </Text>
          </Pressable>
          <Pressable
            style={[styles.tabPill, section === "insights" && styles.tabPillActive]}
            onPress={() => setSection("insights")}
          >
            <Text style={[styles.tabPillText, section === "insights" && styles.tabPillTextActive]}>
              Insights Board ({insights.length})
            </Text>
          </Pressable>
        </View>
      )}

      {Boolean(error) && <Text style={styles.error}>{error}</Text>}

      {section !== "overview" ? (
        <View style={styles.sectionStack}>
          {section === "insights" && (
            <View style={styles.chipsRow}>
              {INSIGHT_KINDS.map((kind) => {
                const count = kind === "all" ? insights.length : insights.filter((i) => i.kind === kind).length;
                const active = insightKind === kind;
                return (
                  <Pressable
                    key={kind}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => setInsightKind(kind)}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {kind === "all" ? "All" : kindLabel(kind)} ({count})
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {!visibleInsights.length ? (
            <View style={styles.emptyCard}>
              <Text style={styles.muted}>
                {section === "flagged"
                  ? "No contradiction or gap findings yet."
                  : "No cross-library findings of this type yet."}
              </Text>
            </View>
          ) : (
            visibleInsights.map((ins, idx) => {
              const badge = kindColors(ins.kind);
              return (
                <View key={`${ins.bundleId}-${idx}`} style={styles.card}>
                  <View style={styles.insightHead}>
                    <View style={[styles.kindBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                      <Text style={[styles.kindBadgeText, { color: badge.text }]}>{kindLabel(ins.kind)}</Text>
                    </View>
                    <Text style={styles.mutedSmall}>
                      {ins.author} · {ins.chapterRef}
                    </Text>
                  </View>
                  <Text style={styles.bodyText}>{ins.text}</Text>
                  {(ins.receipts || []).map((receipt, ri) => (
                    <View key={ri} style={styles.quote}>
                      <Text style={styles.quoteSrc}>
                        {receipt.source} · {receipt.location}
                      </Text>
                      <Text style={styles.quoteBody}>“{receipt.quote}”</Text>
                    </View>
                  ))}
                  <View style={styles.insightFoot}>
                    <Text style={[styles.mutedSmall, { flex: 1 }]} numberOfLines={1}>
                      {ins.reelTitle}
                    </Text>
                    <Pressable style={styles.jumpBtn} onPress={() => onJumpToReel?.(ins.bundleId)}>
                      <Text style={styles.jumpBtnText}>Watch reel →</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
        </View>
      ) : (
        <View style={styles.sectionStack}>
          {!docs.length && (
            <View style={styles.emptyCard}>
              <Text style={styles.mutedCenter}>
                No documents yet. Upload textbooks, slides, notes, or URLs—Savant holds your entire library in memory.
              </Text>
              <Pressable style={styles.primaryBtn} onPress={onUpload}>
                <Text style={styles.primaryBtnText}>Add documents</Text>
              </Pressable>
            </View>
          )}

          {docs.length > 0 && (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.h2}>{library?.title || "Study Library"}</Text>
                  <Text style={styles.muted}>
                    {docs.length} source{docs.length === 1 ? "" : "s"} · {megabytes(library?.corpus?.bytes)} ·{" "}
                    {libraryMeter(library)}
                  </Text>
                </View>
                <View style={[styles.statusPill, { backgroundColor: libStatusColors.bg }]}>
                  <Text style={[styles.statusText, { color: libStatusColors.text }]}>
                    {statusLabel(library?.status || "idle")}
                  </Text>
                </View>
              </View>

              <View style={styles.contextBox}>
                <View style={styles.contextRow}>
                  <Text style={styles.contextLabel}>{formatContextFlex(library, feed)}</Text>
                  {stats.cachedTokens > 0 && (
                    <View style={styles.cacheBadge}>
                      <Text style={styles.cacheBadgeText}>{formatCount(stats.cachedTokens)} cached</Text>
                    </View>
                  )}
                </View>
                <View style={styles.meterTrack}>
                  <View style={[styles.meterFill, { width: `${stats.contextPct}%` }]} />
                </View>
              </View>

              {!isWorking && (
                <Text style={styles.mutedSmall}>{libraryMeter(library)} · whole-library memory · 0 RAG</Text>
              )}

              {isWorking && (
                <View style={styles.pipelineBox}>
                  <View style={styles.pipelineHead}>
                    <View style={styles.orb} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pipelineTitle}>{headline}</Text>
                      <Text style={styles.mutedSmall}>
                        {progress?.detail ||
                          (library?.status === "processing"
                            ? "0 RAG · full context pass"
                            : `${queuedTopics.length} in progress`)}
                      </Text>
                    </View>
                    <Text style={styles.timer}>{formatDuration(elapsedSec)}</Text>
                    <Pressable
                      style={[styles.stopBtn, busyId === "stop" && styles.disabled]}
                      onPress={() => act("stop", () => api.stopGeneration())}
                      disabled={busyId === "stop"}
                      accessibilityLabel="Stop generation"
                    >
                      <Text style={styles.stopBtnText}>{busyId === "stop" ? "Stopping..." : "Stop"}</Text>
                    </Pressable>
                  </View>

                  <View style={styles.stepsGrid}>
                    {PIPELINE_STEPS.map((step, idx) => {
                      const done = idx < stepIdx;
                      const active = idx === stepIdx;
                      return (
                        <View
                          key={step.id}
                          style={[styles.stepCell, done && styles.stepDone, active && styles.stepActive]}
                        >
                          <Text style={styles.stepDot}>{done ? "✓" : idx + 1}</Text>
                          <Text style={styles.stepLabel} numberOfLines={1}>
                            {step.label}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  <View style={styles.meterTrack}>
                    <View
                      style={[
                        styles.meterFill,
                        { width: library?.status === "generating" && batchTotal > 0 ? `${batchPct}%` : "42%" },
                      ]}
                    />
                  </View>

                  {queuedTopics.slice(0, 4).map((t) => {
                    const live = reelStages[t.id];
                    return (
                      <View key={t.id} style={styles.activeRow}>
                        <Text style={styles.activeTitle} numberOfLines={1}>
                          {t.title}
                        </Text>
                        <Text style={styles.liveChip}>{live?.stage || statusLabel(t.status)}</Text>
                        <Pressable
                          style={styles.stopMiniBtn}
                          onPress={() => act(t.id, () => api.stopTopic(t.id))}
                          disabled={busyId === t.id}
                          accessibilityLabel={`Stop ${t.title}`}
                          hitSlop={6}
                        >
                          <Text style={styles.stopMiniText}>×</Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              )}

              {Boolean(library?.error) && <Text style={styles.error}>{library.error}</Text>}

              <View style={styles.sourceList}>
                {docs.map((doc, idx) => (
                  <View key={doc.id} style={[styles.sourceRow, idx === 0 && styles.sourceRowFirst]}>
                    <Text style={styles.sourceName} numberOfLines={1}>
                      {doc.filename}
                    </Text>
                    <View style={styles.sourceMeta}>
                      <Text style={styles.mutedSmall}>{docLabel(doc)}</Text>
                      <Pressable
                        style={[styles.deleteDocBtn, busyId === doc.id && styles.disabled]}
                        onPress={() => confirmDeleteDoc(doc)}
                        disabled={busyId === doc.id}
                        accessibilityLabel={`Remove ${doc.filename}`}
                        hitSlop={8}
                      >
                        <Icon name="trash" size={14} color={COLORS.bad} />
                        <Text style={styles.deleteDocText}>{busyId === doc.id ? "..." : "Remove"}</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>

              <View style={styles.actionsRow}>
                {pendingCount > 0 && (
                  <Pressable
                    style={[styles.secondaryBtn, busyId === "more" && styles.disabled]}
                    onPress={() =>
                      setStylePickerTarget({
                        mode: "batch",
                        title: `Generate next ${Math.min(4, pendingCount)} reels`,
                        currentSkill: "",
                      })
                    }
                    disabled={busyId === "more"}
                  >
                    <Text style={styles.secondaryBtnText}>
                      Generate next {Math.min(4, pendingCount)} ({pendingCount} left)
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  style={[
                    styles.secondaryBtn,
                    (busyId === "rebuild" || library?.status === "processing") && styles.disabled,
                  ]}
                  onPress={() => act("rebuild", () => api.rebuildLibrary())}
                  disabled={busyId === "rebuild" || library?.status === "processing"}
                >
                  <Text style={styles.secondaryBtnText}>Rebuild curriculum</Text>
                </Pressable>
              </View>
            </View>
          )}

          {insights.length > 0 && (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.h2}>Contradictions &amp; Cross-Library Insights</Text>
                  <Text style={styles.muted}>
                    {insights.length} finding{insights.length === 1 ? "" : "s"} ({contradictionCount} contradictions ·{" "}
                    {gapCount} gaps)
                  </Text>
                </View>
                <Pressable style={styles.jumpBtn} onPress={() => setSection("insights")}>
                  <Text style={styles.jumpBtnText}>Open board →</Text>
                </Pressable>
              </View>
              {insights.slice(0, 2).map((ins, idx) => {
                const badge = kindColors(ins.kind);
                return (
                  <Pressable
                    key={`${ins.bundleId}-${idx}`}
                    style={styles.insightPreview}
                    onPress={() => onJumpToReel?.(ins.bundleId)}
                  >
                    <View style={[styles.kindBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                      <Text style={[styles.kindBadgeText, { color: badge.text }]}>{kindLabel(ins.kind)}</Text>
                    </View>
                    <Text style={styles.previewText} numberOfLines={2}>
                      {ins.text}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {topics.length > 0 && (
            <View style={styles.card}>
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.h2}>Topic Roadmap</Text>
                  <Text style={styles.muted}>{topics.length} teaching topics mapped across your library</Text>
                </View>
                <Pressable
                  style={[styles.jumpBtn, selectMode && styles.selectToggleActive]}
                  onPress={() => {
                    setSelectMode((prev) => !prev);
                    setSelectedIds([]);
                  }}
                >
                  <Text style={[styles.jumpBtnText, selectMode && styles.selectToggleTextActive]}>
                    {selectMode ? "Done" : "Choose"}
                  </Text>
                </Pressable>
              </View>

              {selectMode && (
                <View style={styles.selectBar}>
                  <Text style={styles.mutedSmall}>
                    {selectedIds.length
                      ? `${selectedIds.length} topic${selectedIds.length === 1 ? "" : "s"} selected`
                      : "Tap topics below to queue only what you want"}
                  </Text>
                  {selectedIds.length > 0 && (
                    <Pressable
                      style={[styles.topicPrimaryBtn, busyId === "selected" && styles.disabled]}
                      onPress={() =>
                        setStylePickerTarget({
                          mode: "selected",
                          topicIds: selectedIds,
                          title: `Generate ${selectedIds.length} selected reel${selectedIds.length === 1 ? "" : "s"}`,
                          currentSkill: "",
                        })
                      }
                      disabled={busyId === "selected"}
                    >
                      <Text style={styles.topicPrimaryBtnText}>Generate ({selectedIds.length})</Text>
                    </Pressable>
                  )}
                </View>
              )}

              <View style={{ gap: 8 }}>
                {topics.map((topic) => {
                  const live = reelStages[topic.id];
                  const stColors = statusColors(topic.status);
                  const isReady = topic.status === "ready";
                  const isRunningTopic = topic.status === "queued" || topic.status === "generating";
                  const canTrigger = topic.status === "pending" || topic.status === "failed";
                  const canSelect = !isRunningTopic;
                  const isSelected = selectedIds.includes(topic.id);
                  const isBusy = busyId === topic.id;
                  const isExpanded = expandedId === topic.id;

                  const onPressRow = () => {
                    if (selectMode) {
                      if (canSelect) toggleSelected(topic.id);
                      return;
                    }
                    if (isReady) {
                      setExpandedId((prev) => (prev === topic.id ? "" : topic.id));
                    } else if (canTrigger && !isBusy) {
                      setStylePickerTarget({
                        mode: topic.status === "failed" ? "retry" : "generate",
                        topicId: topic.id,
                        title: topic.title,
                        currentSkill: topic.skill || "",
                      });
                    }
                  };

                  return (
                    <View key={topic.id} style={[styles.topicWrap, isSelected && styles.topicWrapSelected]}>
                      <Pressable style={styles.topicRow} onPress={onPressRow}>
                        {selectMode && canSelect && (
                          <View style={[styles.selectCheck, isSelected && styles.selectCheckActive]}>
                            {isSelected && <Icon name="check" size={12} color={COLORS.accentText} filled />}
                          </View>
                        )}
                        <View style={styles.chapterTag}>
                          <Text style={styles.chapterTagText} numberOfLines={1}>
                            {topic.chapter_ref || "Topic"}
                          </Text>
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={styles.topicTitle} numberOfLines={2}>
                            {topic.title}
                          </Text>
                          {Boolean(topic.skill) && (
                            <Text style={styles.mutedSmall}>{titleCase(topic.skill)}</Text>
                          )}
                        </View>
                        <View style={[styles.statusPill, { backgroundColor: stColors.bg }]}>
                          <Text style={[styles.statusText, { color: stColors.text }]} numberOfLines={1}>
                            {live?.stage && isRunningTopic
                              ? live.stage
                              : statusLabel(topic.status)}
                          </Text>
                        </View>
                        {!selectMode && isRunningTopic && (
                          <Pressable
                            style={styles.stopMiniBtn}
                            onPress={() => act(topic.id, () => api.stopTopic(topic.id))}
                            disabled={isBusy}
                            accessibilityLabel={`Stop ${topic.title}`}
                            hitSlop={6}
                          >
                            <Text style={styles.stopMiniText}>×</Text>
                          </Pressable>
                        )}
                        {!selectMode && canTrigger && (
                          <Pressable
                            style={styles.iconBtnSmall}
                            onPress={() =>
                              setStylePickerTarget({
                                mode: topic.status === "failed" ? "retry" : "generate",
                                topicId: topic.id,
                                title: topic.title,
                                currentSkill: topic.skill || "",
                              })
                            }
                            disabled={isBusy}
                          >
                            <Icon name={topic.status === "failed" ? "refresh" : "play"} size={14} color={COLORS.accent} />
                          </Pressable>
                        )}
                      </Pressable>

                      {isReady && isExpanded && (
                        <View style={styles.topicActions}>
                          <Pressable
                            style={styles.topicPrimaryBtn}
                            onPress={() => onJumpToReel?.(topic.id)}
                          >
                            <Icon name="play" size={13} color={COLORS.accentText} filled />
                            <Text style={styles.topicPrimaryBtnText}>Watch</Text>
                          </Pressable>
                          <Pressable
                            style={[styles.topicSecondaryBtn, isBusy && styles.disabled]}
                            onPress={() => {
                              setExpandedId("");
                              act(topic.id, () => api.generateTopic(topic.id, topic.skill || null));
                            }}
                            disabled={isBusy}
                          >
                            <Icon name="refresh" size={13} color={COLORS.text} />
                            <Text style={styles.topicSecondaryBtnText}>Regenerate</Text>
                          </Pressable>
                          <Pressable
                            style={[styles.topicSecondaryBtn, isBusy && styles.disabled]}
                            onPress={() =>
                              setStylePickerTarget({
                                mode: "generate",
                                topicId: topic.id,
                                title: topic.title,
                                currentSkill: topic.skill || "",
                              })
                            }
                            disabled={isBusy}
                          >
                            <Text style={styles.topicSecondaryBtnText}>Change style</Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      )}

      <Modal
        visible={Boolean(stylePickerTarget)}
        transparent
        animationType="slide"
        onRequestClose={() => setStylePickerTarget(null)}
      >
        <View style={styles.pickerBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setStylePickerTarget(null)} />
          <View style={styles.pickerSheet}>
            <View style={styles.pickerHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pickerEyebrow}>Choose animation style</Text>
                <Text style={styles.pickerTitle} numberOfLines={2}>
                  {stylePickerTarget?.title || "Generate reel"}
                </Text>
              </View>
              <Pressable style={styles.iconBtnSmall} onPress={() => setStylePickerTarget(null)}>
                <Text style={styles.pickerCloseText}>x</Text>
              </Pressable>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.pickerList}>
              <Pressable
                style={[styles.styleOption, styles.styleOptionRandom]}
                onPress={() => runStyleChoice(stylePickerTarget, null)}
              >
                <Text style={styles.styleOptionTextBold}>Random (Surprise me)</Text>
                <Text style={styles.mutedSmall}>Picks any available visual style</Text>
              </Pressable>

              {skills.map((skill) => {
                const current = stylePickerTarget?.currentSkill === skill.id;
                return (
                  <Pressable
                    key={skill.id}
                    style={[styles.styleOption, current && styles.styleOptionCurrent]}
                    onPress={() => runStyleChoice(stylePickerTarget, skill.id)}
                  >
                    <Text style={styles.styleOptionText}>{skill.label}</Text>
                    {current && <Text style={styles.currentTag}>Current</Text>}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, gap: 14 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 36 },
  h1: { color: COLORS.accent, fontFamily: FONTS.extrabold, fontSize: 22 },
  h2: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 16 },
  muted: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13, lineHeight: 18 },
  mutedSmall: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11.5 },
  mutedCenter: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13.5, textAlign: "center", lineHeight: 20 },
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 13 },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnSmall: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel2,
    alignItems: "center",
    justifyContent: "center",
  },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tabPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel,
  },
  tabPillActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  tabPillText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12 },
  tabPillTextActive: { color: COLORS.accentText },
  sectionStack: { gap: 16 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel,
  },
  chipActive: { borderColor: COLORS.ok, backgroundColor: "rgba(74, 222, 128, 0.12)" },
  chipText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12 },
  chipTextActive: { color: COLORS.text },
  emptyCard: {
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    alignItems: "center",
    gap: 12,
  },
  card: {
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  cardHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  statusPill: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, alignSelf: "flex-start" },
  statusText: { fontFamily: FONTS.medium, fontSize: 11 },
  contextBox: {
    backgroundColor: COLORS.panel2,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 11,
    gap: 8,
  },
  contextRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" },
  contextLabel: { color: COLORS.accent, fontFamily: FONTS.semibold, fontSize: 12 },
  cacheBadge: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(48,209,88,0.35)",
    backgroundColor: "rgba(48,209,88,0.12)",
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  cacheBadgeText: { color: "#80E89D", fontFamily: FONTS.bold, fontSize: 10.5 },
  meterTrack: { height: 6, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.10)", overflow: "hidden" },
  meterFill: { height: "100%", borderRadius: 999, backgroundColor: COLORS.accent },
  pipelineBox: {
    backgroundColor: COLORS.panel2,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    padding: 12,
    gap: 10,
  },
  pipelineHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  orb: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.accent },
  pipelineTitle: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 13 },
  timer: {
    color: COLORS.accent,
    fontFamily: FONTS.semibold,
    fontSize: 12,
    backgroundColor: "rgba(255,255,255,0.08)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  stepsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  stepCell: {
    flexBasis: "48%",
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel,
  },
  stepDone: { borderColor: "rgba(48,209,88,0.4)" },
  stepActive: { borderColor: COLORS.accent },
  stepDot: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 11 },
  stepLabel: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 11.5, flex: 1 },
  activeRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  activeTitle: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 12, flex: 1 },
  liveChip: { color: COLORS.cyan, fontFamily: FONTS.semibold, fontSize: 11 },
  stopBtn: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(229, 115, 115, 0.45)",
    backgroundColor: "rgba(229, 115, 115, 0.16)",
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  stopBtnText: { color: COLORS.bad, fontFamily: FONTS.bold, fontSize: 11.5 },
  stopMiniBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: "rgba(229, 115, 115, 0.4)",
    backgroundColor: "rgba(229, 115, 115, 0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  stopMiniText: { color: COLORS.bad, fontFamily: FONTS.bold, fontSize: 14, lineHeight: 16 },
  sourceList: { marginTop: 2 },
  sourceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  sourceRowFirst: { borderTopWidth: 0 },
  sourceName: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 13, flex: 1 },
  sourceMeta: { flexDirection: "row", alignItems: "center", gap: 8 },
  deleteDocBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(229, 115, 115, 0.35)",
    backgroundColor: "rgba(229, 115, 115, 0.12)",
  },
  deleteDocText: { color: COLORS.bad, fontFamily: FONTS.semibold, fontSize: 11.5 },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
  secondaryBtn: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  secondaryBtnText: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 13 },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  primaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 13.5 },
  insightHead: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  kindBadge: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  kindBadgeText: { fontFamily: FONTS.medium, fontSize: 11 },
  bodyText: { color: COLORS.text, fontFamily: FONTS.regular, fontSize: 13.5, lineHeight: 19 },
  quote: { borderLeftWidth: 2, borderLeftColor: COLORS.borderStrong, paddingLeft: 10, gap: 2 },
  quoteSrc: { color: COLORS.muted, fontFamily: FONTS.semibold, fontSize: 11 },
  quoteBody: { color: COLORS.text, fontFamily: FONTS.regular, fontSize: 12.5, lineHeight: 18 },
  insightFoot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  jumpBtn: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  jumpBtnText: { color: COLORS.accent, fontFamily: FONTS.semibold, fontSize: 11.5 },
  insightPreview: {
    backgroundColor: COLORS.panel2,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    gap: 6,
  },
  previewText: { color: COLORS.text, fontFamily: FONTS.regular, fontSize: 13, lineHeight: 18 },
  topicWrap: {
    backgroundColor: COLORS.panel2,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: "hidden",
  },
  topicWrapSelected: {
    borderColor: COLORS.accent,
  },
  selectToggleActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  selectToggleTextActive: {
    color: COLORS.accentText,
  },
  selectBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 4,
  },
  selectCheck: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel,
    alignItems: "center",
    justifyContent: "center",
  },
  selectCheckActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  topicRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  topicActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingBottom: 10,
    paddingTop: 2,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  topicPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accent,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  topicPrimaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 12 },
  topicSecondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  topicSecondaryBtnText: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 12 },
  pickerBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.78)",
    justifyContent: "flex-end",
  },
  pickerSheet: {
    maxHeight: "74%",
    backgroundColor: COLORS.panel,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: COLORS.borderStrong,
    padding: 16,
    gap: 12,
  },
  pickerHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  pickerEyebrow: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12 },
  pickerTitle: { color: COLORS.accent, fontFamily: FONTS.semibold, fontSize: 16, marginTop: 4 },
  pickerCloseText: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 13 },
  pickerList: { gap: 8, paddingBottom: 12 },
  styleOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: COLORS.panel2,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 8,
  },
  styleOptionRandom: { borderColor: COLORS.borderStrong },
  styleOptionCurrent: { borderColor: COLORS.ok },
  styleOptionTextBold: { color: COLORS.accent, fontFamily: FONTS.semibold, fontSize: 14 },
  styleOptionText: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 14 },
  currentTag: { color: COLORS.ok, fontFamily: FONTS.medium, fontSize: 11 },
  chapterTag: {
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: 96,
  },
  chapterTagText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11 },
  topicTitle: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 13, flex: 1 },
  disabled: { opacity: 0.45 },
});
