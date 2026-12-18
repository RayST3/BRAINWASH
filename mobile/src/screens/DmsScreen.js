import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { api } from "../api/client";
import Icon from "../components/Icons";
import { COLORS, FONTS } from "../theme";
import DmChatScreen from "./DmChatScreen";

export default function DmsScreen({
  kbScreenY = 0,
  tabFocused = false,
  serverEpoch = 0,
  requestedThreadId = "",
  onRequestedHandled,
  onActiveThreadChange,
}) {
  const [threads, setThreads] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (requestedThreadId) {
      setOpenId(requestedThreadId);
      onRequestedHandled?.();
    }
  }, [requestedThreadId, onRequestedHandled]);

  useEffect(() => {
    onActiveThreadChange?.(openId || "");
  }, [openId, onActiveThreadChange]);

  const load = () =>
    api
      .dms()
      .then(setThreads)
      .catch((err) => setError(err.message));

  useEffect(() => {
    load();
  }, [serverEpoch]);

  useEffect(() => {
    if (tabFocused) load();
  }, [tabFocused]);

  const newChat = async () => {
    setError("");
    try {
      const thread = await api.createDm();
      setThreads((current) => [thread, ...current]);
      setOpenId(thread.id);
    } catch (err) {
      setError(err.message);
    }
  };

  if (openId) {
    return (
      <DmChatScreen
        threadId={openId}
        kbScreenY={kbScreenY}
        onBack={() => {
          setOpenId(null);
          load();
        }}
      />
    );
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <Text style={styles.h1}>DMs</Text>
        <Pressable style={styles.iconBtn} onPress={newChat} accessibilityLabel="New chat">
          <Icon name="plus" size={18} color={COLORS.text} />
        </Pressable>
      </View>

      {Boolean(error) && <Text style={styles.error}>{error}</Text>}

      {threads.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.mutedCenter}>Ask Savant anything about all your documents.</Text>
          <Pressable style={styles.primaryBtn} onPress={newChat}>
            <Text style={styles.primaryBtnText}>Start a chat</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.list}>
          {threads.map((thread) => (
            <Pressable
              key={thread.id}
              style={styles.row}
              onPress={() => setOpenId(thread.id)}
            >
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>S</Text>
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{thread.title}</Text>
                <Text style={styles.muted} numberOfLines={1}>
                  {thread.last_message || "New conversation"}
                </Text>
              </View>
              <Text style={styles.date}>{new Date(thread.updated_at).toLocaleDateString()}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, gap: 14 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 36 },
  h1: { color: COLORS.accent, fontFamily: FONTS.extrabold, fontSize: 22 },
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
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 13 },
  emptyCard: {
    backgroundColor: COLORS.panel,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    alignItems: "center",
    gap: 12,
  },
  mutedCenter: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 14, textAlign: "center" },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  primaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 13.5 },
  list: { gap: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    backgroundColor: COLORS.panel,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { color: COLORS.accentText, fontFamily: FONTS.extrabold, fontSize: 15 },
  rowBody: { flex: 1, gap: 2 },
  rowTitle: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 14.5 },
  muted: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13 },
  date: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 11.5 },
});
