import { useCallback, useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api } from "../api/client";
import Icon from "../components/Icons";
import MarkdownText from "../components/MarkdownText";
import { COLORS, FONTS } from "../theme";
import { usageLabel } from "../utils";

export default function DmChatScreen({ threadId, onBack, kbScreenY = 0 }) {
  const [thread, setThread] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState("");
  const [kbPad, setKbPad] = useState(0);
  const listRef = useRef(null);
  const screenRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api
      .dm(threadId)
      .then((loaded) => {
        if (cancelled) return;
        setThread((current) => {
          if (busy && current?.messages?.length > (loaded?.messages?.length || 0)) {
            return current;
          }
          return loaded;
        });
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  const updateKbPad = useCallback(() => {
    if (!kbScreenY || kbScreenY <= 0) {
      setKbPad(0);
      return;
    }
    screenRef.current?.measureInWindow((_x, y, _w, h) => {
      const overlap = Math.max(0, Math.round(y + h - kbScreenY));
      setKbPad(overlap);
    });
  }, [kbScreenY]);

  useEffect(() => {
    const id = requestAnimationFrame(updateKbPad);
    return () => cancelAnimationFrame(id);
  }, [updateKbPad]);

  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 80);
    });
    return () => sub.remove();
  }, []);

  const send = async () => {
    const question = text.trim();
    if (!question || busy) return;
    setText("");
    setBusy(true);
    setStreamText("");
    setError("");
    setThread((current) => ({
      ...current,
      messages: [...(current?.messages || []), { role: "user", text: question }],
    }));
    setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 60);
    try {
      let accumulated = "";
      const done = await api.sendDmStream(threadId, question, {
        onDelta: (delta) => {
          accumulated += delta;
          setStreamText(accumulated);
          listRef.current?.scrollToEnd?.({ animated: false });
        },
      });
      const reply = done?.message || {};
      const finalText = reply.answer || accumulated;
      setThread((current) => ({
        ...current,
        messages: [
          ...(current?.messages || []),
          { role: "assistant", text: finalText, usage: reply.usage },
        ],
      }));
      setStreamText("");
      setTimeout(() => listRef.current?.scrollToEnd?.({ animated: true }), 60);
    } catch (err) {
      setStreamText("");
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      ref={screenRef}
      onLayout={updateKbPad}
      style={[styles.screen, kbPad > 0 && { paddingBottom: kbPad }]}
    >
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={onBack} accessibilityLabel="Back to DMs">
          <Icon name="back" size={20} color={COLORS.text} />
        </Pressable>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>S</Text>
        </View>
        <View>
          <Text style={styles.title}>Savant</Text>
          <Text style={styles.subtitle}>reads all your documents</Text>
        </View>
      </View>

      <ScrollView
        ref={listRef}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {(thread?.messages || []).map((msg, idx) => {
          const isUser = msg.role === "user";
          return (
            <View key={idx} style={[styles.row, isUser ? styles.rowUser : styles.rowAssistant]}>
              <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant]}>
                {isUser ? (
                  <Text style={styles.userText}>{msg.text}</Text>
                ) : (
                  <MarkdownText text={msg.text} />
                )}
                {Boolean(msg.usage) && (
                  <View style={styles.usagePill}>
                    <Text style={styles.usageText}>{usageLabel(msg.usage)}</Text>
                  </View>
                )}
              </View>
            </View>
          );
        })}

        {busy && (
          <View style={[styles.row, styles.rowAssistant]}>
            <View style={[styles.bubble, styles.bubbleAssistant]}>
              {streamText ? (
                <MarkdownText text={`${streamText} ▍`} />
              ) : (
                <Text style={styles.typing}>Savant is reading your library...</Text>
              )}
            </View>
          </View>
        )}

        {Boolean(error) && <Text style={styles.error}>{error}</Text>}
      </ScrollView>

      <View style={styles.form}>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={setText}
          placeholder="Message Savant"
          placeholderTextColor={COLORS.muted}
          maxLength={4000}
          returnKeyType="send"
          onSubmitEditing={send}
        />
        <Pressable
          style={[styles.sendBtn, (busy || !text.trim()) && styles.disabled]}
          onPress={send}
          disabled={busy || !text.trim()}
          accessibilityLabel="Send message"
        >
          <Icon name="send" size={18} color={COLORS.accentText} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel2,
    alignItems: "center",
    justifyContent: "center",
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { color: COLORS.accentText, fontFamily: FONTS.extrabold, fontSize: 15 },
  title: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 15 },
  subtitle: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 12 },
  list: { flex: 1 },
  listContent: { padding: 14, gap: 10 },
  row: { flexDirection: "row" },
  rowUser: { justifyContent: "flex-end" },
  rowAssistant: { justifyContent: "flex-start" },
  bubble: {
    maxWidth: "85%",
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 6,
  },
  bubbleUser: {
    backgroundColor: COLORS.panel2,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  bubbleAssistant: {
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  userText: { color: COLORS.accent, fontFamily: FONTS.medium, fontSize: 14, lineHeight: 19 },
  usagePill: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  usageText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11 },
  typing: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 13 },
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 13 },
  form: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.bg,
  },
  input: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel,
    color: COLORS.text,
    fontFamily: FONTS.regular,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  disabled: { opacity: 0.45 },
});
