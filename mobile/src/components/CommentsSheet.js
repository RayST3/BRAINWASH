import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api } from "../api/client";
import { COLORS, FONTS, kindColors } from "../theme";
import { kindLabel, usageLabel } from "../utils";
import MarkdownText from "./MarkdownText";

export default function CommentsSheet({ bundleId, visible, onClose, onCountChange }) {
  const [fauxComments, setFauxComments] = useState([]);
  const [comments, setComments] = useState([]);
  const [question, setQuestion] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [streamAnswer, setStreamAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [kbScreenY, setKbScreenY] = useState(0);
  const [kbPad, setKbPad] = useState(0);
  const listRef = useRef(null);
  const sheetBackdropRef = useRef(null);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s1 = Keyboard.addListener(showEvt, (e) => setKbScreenY(e.endCoordinates?.screenY || 0));
    const s2 = Keyboard.addListener(hideEvt, () => setKbScreenY(0));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const updateKbPad = useCallback(() => {
    if (!kbScreenY || kbScreenY <= 0) {
      setKbPad(0);
      return;
    }
    sheetBackdropRef.current?.measureInWindow((_x, y, _w, h) => {
      setKbPad(Math.max(0, Math.round(y + h - kbScreenY)));
    });
  }, [kbScreenY]);

  useEffect(() => {
    const id = requestAnimationFrame(updateKbPad);
    return () => cancelAnimationFrame(id);
  }, [updateKbPad]);

  useEffect(() => {
    if (!visible || !bundleId) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .comments(bundleId)
      .then((data) => {
        if (cancelled) return;
        const faux = data.faux_comments || [];
        const user = data.comments || [];
        setFauxComments(faux);
        setComments(user);
        onCountChange?.(faux.length + user.length);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, bundleId, onCountChange]);

  const submit = async () => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    setQuestion("");
    setPendingQuestion(trimmed);
    setStreamAnswer("");
    setBusy(true);
    setError("");
    setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 60);
    try {
      let accumulated = "";
      const done = await api.askStream(bundleId, trimmed, {
        onDelta: (delta) => {
          accumulated += delta;
          setStreamAnswer(accumulated);
          listRef.current?.scrollToEnd?.({ animated: false });
        },
      });
      const comment = done?.comment || { question: trimmed, answer: accumulated };
      setComments((current) => {
        const next = [...current, comment];
        onCountChange?.(fauxComments.length + next.length);
        return next;
      });
      setPendingQuestion("");
      setStreamAnswer("");
      setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 80);
    } catch (err) {
      setPendingQuestion("");
      setStreamAnswer("");
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const totalCount = fauxComments.length + comments.length;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View
        ref={sheetBackdropRef}
        onLayout={updateKbPad}
        style={[styles.backdrop, kbPad > 0 && { paddingBottom: kbPad }]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{totalCount} comments &amp; doubts</Text>
            <Pressable style={styles.closeBtn} onPress={onClose} accessibilityLabel="Close comments">
              <Text style={styles.closeText}>x</Text>
            </Pressable>
          </View>

          <ScrollView
            ref={listRef}
            style={styles.list}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          >
            {loading && <ActivityIndicator color={COLORS.accent} style={{ marginVertical: 16 }} />}

            {fauxComments.map((comment, index) => {
              const badge = kindColors(comment.kind);
              return (
                <View key={`faux-${index}`} style={styles.commentCard}>
                  <View style={styles.fauxMeta}>
                    <Text style={styles.author}>{comment.author}</Text>
                    <View style={[styles.kindBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                      <Text style={[styles.kindBadgeText, { color: badge.text }]}>{kindLabel(comment.kind)}</Text>
                    </View>
                  </View>
                  <MarkdownText text={comment.text} />
                  {(comment.receipts || []).map((receipt, ri) => (
                    <Text key={ri} style={styles.receipt}>
                      {receipt.source} · {receipt.location}: “{receipt.quote}”
                    </Text>
                  ))}
                </View>
              );
            })}

            {!loading && comments.length === 0 && (
              <Text style={styles.muted}>
                Ask a doubt — Savant answers from your whole library, not just this reel.
              </Text>
            )}

            {comments.map((comment, index) => (
              <View key={`user-${index}`} style={styles.commentCard}>
                <Text style={styles.question}>{comment.question}</Text>
                <MarkdownText text={comment.answer} />
                {Boolean(comment.usage) && (
                  <View style={styles.usagePill}>
                    <Text style={styles.usageText}>{usageLabel(comment.usage)}</Text>
                  </View>
                )}
              </View>
            ))}

            {busy && (
              <View style={styles.commentCard}>
                {Boolean(pendingQuestion) && <Text style={styles.question}>{pendingQuestion}</Text>}
                {streamAnswer ? (
                  <MarkdownText text={`${streamAnswer} ▍`} />
                ) : (
                  <Text style={styles.typing}>Savant is reading your library...</Text>
                )}
              </View>
            )}
          </ScrollView>

          {Boolean(error) && <Text style={styles.error}>{error}</Text>}

          <View style={styles.form}>
            <TextInput
              style={styles.input}
              value={question}
              onChangeText={setQuestion}
              placeholder="Ask a doubt"
              placeholderTextColor={COLORS.muted}
              maxLength={2000}
              returnKeyType="send"
              onSubmitEditing={submit}
            />
            <Pressable
              style={[styles.sendBtn, (busy || !question.trim()) && styles.disabled]}
              onPress={submit}
              disabled={busy || !question.trim()}
            >
              <Text style={styles.sendBtnText}>Ask</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.72)",
    justifyContent: "flex-end",
  },
  sheet: {
    maxHeight: "78%",
    backgroundColor: COLORS.panel,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 18,
    gap: 10,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headerTitle: { color: COLORS.text, fontFamily: FONTS.bold, fontSize: 16 },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel2,
    alignItems: "center",
    justifyContent: "center",
  },
  closeText: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 14 },
  list: { maxHeight: 420 },
  listContent: { gap: 10, paddingBottom: 6 },
  commentCard: {
    backgroundColor: COLORS.panel2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  fauxMeta: { flexDirection: "row", alignItems: "center", gap: 8 },
  author: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 12 },
  kindBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  kindBadgeText: { fontFamily: FONTS.medium, fontSize: 11 },
  receipt: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 11.5, lineHeight: 16 },
  question: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 13.5 },
  usagePill: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 2,
  },
  usageText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11 },
  muted: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13, lineHeight: 18 },
  typing: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 13 },
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 12.5 },
  form: { flexDirection: "row", gap: 8, alignItems: "center" },
  input: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    color: COLORS.text,
    fontFamily: FONTS.regular,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sendBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  sendBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 13.5 },
  disabled: { opacity: 0.45 },
});
