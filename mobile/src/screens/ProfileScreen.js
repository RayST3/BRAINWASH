import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { clearBundleCache } from "../api/client";
import {
  getApiBaseUrl,
  getDefaultApiUrl,
  pingHealth,
  resetApiBaseUrl,
  saveApiBaseUrl,
} from "../api/config";
import { COLORS, FONTS } from "../theme";
import { computeCacheStats, formatContextFlex, formatCount } from "../utils";

export default function ProfileScreen({
  feed = [],
  library,
  skills = [],
  onServerChanged,
  notifyEnabled = true,
  notifyStatus = null,
  onToggleNotify,
  onTestNotify,
}) {
  const stylesSeen = new Set(feed.map((item) => item.skill));
  const docs = library?.documents || [];
  const topics = library?.topics || [];
  const stats = computeCacheStats(library, feed);

  const [serverInput, setServerInput] = useState(() => getApiBaseUrl());
  const [testing, setTesting] = useState(false);
  const [pingResult, setPingResult] = useState(null);

  useEffect(() => {
    setServerInput(getApiBaseUrl());
  }, []);

  const testAndSaveServer = async (targetUrl = serverInput) => {
    setTesting(true);
    setPingResult(null);
    try {
      const saved = await saveApiBaseUrl(targetUrl);
      setServerInput(saved);
      const ping = await pingHealth(saved);
      clearBundleCache();
      setPingResult({ ok: true, text: `Connected (${ping.latencyMs} ms)` });
      onServerChanged?.(saved);
    } catch (err) {
      setPingResult({ ok: false, text: err?.message || "Connection failed" });
    } finally {
      setTesting(false);
    }
  };

  const resetServer = async () => {
    const def = await resetApiBaseUrl();
    setServerInput(def);
    clearBundleCache();
    setPingResult(null);
    onServerChanged?.(def);
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.header}>
        <Text style={styles.h1}>You</Text>
      </View>

      <View style={styles.profileCard}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>B</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.h2}>{library?.title || "BRAINWASH learner"}</Text>
          <Text style={styles.muted}>{formatContextFlex(library, feed)}</Text>
        </View>
      </View>

      <View style={styles.statsGrid}>
        <View style={styles.statCard}>
          <Text style={styles.statNum}>{docs.length}</Text>
          <Text style={styles.statLbl}>Documents</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statNum}>{topics.length}</Text>
          <Text style={styles.statLbl}>Topics</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statNum}>{feed.length}</Text>
          <Text style={styles.statLbl}>Reels</Text>
        </View>
        <View style={styles.statWide}>
          <Text style={styles.statLbl}>Context in memory</Text>
          <Text style={styles.statNum}>{formatCount(stats.libraryTokens)} / 4.0M</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statNum}>{stats.cachePct}%</Text>
          <Text style={styles.statLbl}>KV-cache hit rate</Text>
        </View>
        <View style={[styles.statCard, { flexBasis: "60%" }]}>
          <Text style={styles.statNum}>{formatCount(stats.cachedTokens)}</Text>
          <Text style={styles.statLbl}>Cached tokens saved</Text>
        </View>
      </View>

      <View style={styles.panel}>
        <Text style={styles.panelTitle}>4.0M Context &amp; Prefix Cache</Text>
        <Text style={styles.muted}>
          {formatContextFlex(library, feed)} · {stylesSeen.size} styles seen
        </Text>
        <View style={styles.meterTrack}>
          <View style={[styles.meterFill, { width: `${stats.contextPct}%` }]} />
        </View>
      </View>

      <View style={styles.panel}>
        <Text style={styles.panelTitle}>Backend Server URL</Text>
        <Text style={styles.mutedSmall}>
          Enter your computer LAN IP (e.g. http://192.168.1.42:8000) or HTTPS tunnel URL for Expo Go on phone.
        </Text>
        <TextInput
          style={styles.input}
          value={serverInput}
          onChangeText={setServerInput}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder={getDefaultApiUrl()}
          placeholderTextColor={COLORS.muted}
        />
        <View style={styles.serverActions}>
          <Pressable
            style={[styles.primaryBtn, testing && styles.disabled]}
            onPress={() => testAndSaveServer(serverInput)}
            disabled={testing}
          >
            <Text style={styles.primaryBtnText}>{testing ? "Testing..." : "Save & Test Ping"}</Text>
          </Pressable>
          <Pressable style={styles.secondaryBtn} onPress={resetServer}>
            <Text style={styles.secondaryBtnText}>Reset Default</Text>
          </Pressable>
        </View>
        {Boolean(pingResult) && (
          <Text style={[styles.pingStatus, pingResult.ok ? styles.okText : styles.badText]}>
            {pingResult.text}
          </Text>
        )}
      </View>

      <View style={styles.panel}>
        <View style={styles.notifyHead}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.panelTitle}>Notifications</Text>
            <Text style={styles.mutedSmall}>
              Reading done, new reels, comment answers, and DM replies
            </Text>
          </View>
          <Pressable
            style={[styles.secondaryBtn, notifyEnabled && styles.notifyOnBtn]}
            onPress={onToggleNotify}
          >
            <Text style={[styles.secondaryBtnText, notifyEnabled && styles.notifyOnText]}>
              {notifyEnabled ? "On" : "Off"}
            </Text>
          </Pressable>
        </View>
        <View style={styles.serverActions}>
          <Pressable style={styles.secondaryBtn} onPress={onTestNotify}>
            <Text style={styles.secondaryBtnText}>Send test notification</Text>
          </Pressable>
        </View>
        {Boolean(notifyStatus) && (
          <Text style={styles.mutedSmall}>
            Mode: {notifyStatus.mode === "remote" ? "Remote + local push" : notifyStatus.mode === "local" ? "Live local push (Expo Go)" : "Permission denied"}
          </Text>
        )}
      </View>

      <View style={styles.panel}>
        <Text style={styles.panelTitle}>Animation styles</Text>
        <View style={styles.chips}>
          {skills.map((skill) => {
            const seen = stylesSeen.has(skill.id);
            return (
              <View key={skill.id} style={[styles.chip, seen && styles.chipSeen]}>
                <Text style={[styles.chipText, seen && styles.chipTextSeen]}>{skill.label}</Text>
              </View>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, gap: 14 },
  header: { minHeight: 36, justifyContent: "center" },
  h1: { color: COLORS.accent, fontFamily: FONTS.extrabold, fontSize: 22 },
  h2: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 16 },
  muted: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 13, lineHeight: 18 },
  mutedSmall: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 12, lineHeight: 17 },
  profileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: COLORS.panel,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 15,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { color: COLORS.accentText, fontFamily: FONTS.extrabold, fontSize: 20 },
  statsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  statCard: {
    flexBasis: "30%",
    flexGrow: 1,
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 4,
  },
  statWide: {
    flexBasis: "100%",
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  statNum: { color: COLORS.accent, fontFamily: FONTS.semibold, fontVariant: ["tabular-nums"], fontSize: 18 },
  statLbl: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 12 },
  panel: {
    backgroundColor: COLORS.panel,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  panelTitle: { color: COLORS.secondary, fontFamily: FONTS.medium, fontSize: 13 },
  notifyHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  notifyOnBtn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  notifyOnText: { color: COLORS.accentText },
  meterTrack: { height: 7, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.1)", overflow: "hidden" },
  meterFill: { height: "100%", borderRadius: 999, backgroundColor: COLORS.accent },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    color: COLORS.text,
    fontFamily: FONTS.regular,
    fontSize: 13.5,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  serverActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  primaryBtn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  primaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 13 },
  secondaryBtn: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  secondaryBtnText: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 13 },
  pingStatus: { fontFamily: FONTS.semibold, fontSize: 12.5 },
  okText: { color: COLORS.ok },
  badText: { color: COLORS.bad },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panel2,
  },
  chipSeen: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
  chipText: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12 },
  chipTextSeen: { color: COLORS.accentText },
  disabled: { opacity: 0.45 },
});
