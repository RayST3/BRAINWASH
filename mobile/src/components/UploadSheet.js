import * as DocumentPicker from "expo-document-picker";
import { useState } from "react";
import {
  KeyboardAvoidingView,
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
import { COLORS, FONTS } from "../theme";

export default function UploadSheet({ visible, onClose, onDone }) {
  const [files, setFiles] = useState([]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const handleClose = () => {
    if (busy) return;
    setFiles([]);
    setUrl("");
    setError("");
    onClose?.();
  };

  const pickFiles = async () => {
    setError("");
    try {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: [
          "application/pdf",
          "text/*",
          "application/json",
          "application/xml",
          "image/*",
          "*/*",
        ],
      });
      if (!res.canceled && res.assets?.length) {
        setFiles((prev) => {
          const seen = new Set(prev.map((f) => f.uri || f.name));
          const unique = res.assets.filter((asset) => {
            const key = asset.uri || asset.name;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return [...prev, ...unique];
        });
      }
    } catch (err) {
      setError(err.message || "Could not open file picker");
    }
  };

  const removeFile = (index) => {
    setFiles((prev) => prev.filter((_, idx) => idx !== index));
  };

  const submit = async () => {
    if (busy) return;
    if (!files.length && !url.trim()) {
      setError("Pick files or paste a URL");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (files.length) {
        await api.upload(files);
        setFiles([]);
      }
      if (url.trim()) {
        await api.uploadUrl(url.trim());
        setUrl("");
      }
      onDone?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Add to library</Text>
            <Pressable style={styles.closeBtn} onPress={handleClose} disabled={busy} accessibilityLabel="Close upload">
              <Text style={styles.closeText}>x</Text>
            </Pressable>
          </View>

          <Pressable style={styles.dropzone} onPress={pickFiles}>
            <Text style={styles.dropzoneTitle}>
              {files.length
                ? `${files.length} file${files.length === 1 ? "" : "s"} selected`
                : "Choose documents"}
            </Text>
            <Text style={styles.muted}>PDF, text, Markdown, JSON, XML, images - up to 50 MiB each</Text>
          </Pressable>

          {files.length > 0 && (
            <ScrollView style={styles.fileList} showsVerticalScrollIndicator={false}>
              {files.map((file, idx) => (
                <View key={`${file.uri}-${idx}`} style={styles.fileRow}>
                  <Text style={styles.fileName} numberOfLines={1}>
                    {file.name}
                  </Text>
                  <Text style={styles.fileSize}>
                    {Math.max(1, Math.round((file.size || 1024) / 1024))} KB
                  </Text>
                  <Pressable
                    style={styles.removeFileBtn}
                    onPress={() => removeFile(idx)}
                    disabled={busy}
                    accessibilityLabel={`Remove ${file.name}`}
                    hitSlop={6}
                  >
                    <Text style={styles.removeFileText}>×</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          )}

          <View style={styles.divider}>
            <View style={styles.line} />
            <Text style={styles.orText}>or</Text>
            <View style={styles.line} />
          </View>

          <TextInput
            style={styles.input}
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="GitHub repository or website URL"
            placeholderTextColor={COLORS.muted}
          />

          {Boolean(error) && <Text style={styles.error}>{error}</Text>}

          <Pressable
            style={[styles.primaryBtn, busy && styles.disabled]}
            onPress={submit}
            disabled={busy}
          >
            <Text style={styles.primaryBtnText}>{busy ? "Adding..." : "Add to library"}</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.74)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: COLORS.panel,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: COLORS.borderStrong,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 22,
    gap: 12,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 17 },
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
  dropzone: {
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    padding: 20,
    alignItems: "center",
    gap: 6,
  },
  dropzoneTitle: { color: COLORS.accent, fontFamily: FONTS.bold, fontSize: 15 },
  muted: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 12, textAlign: "center" },
  fileList: { maxHeight: 110 },
  fileRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 4, gap: 10 },
  fileName: { color: COLORS.text, fontFamily: FONTS.medium, fontSize: 13, flex: 1 },
  fileSize: { color: COLORS.muted, fontFamily: FONTS.medium, fontSize: 12 },
  removeFileBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(229, 115, 115, 0.35)",
    backgroundColor: "rgba(229, 115, 115, 0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  removeFileText: { color: COLORS.bad, fontFamily: FONTS.bold, fontSize: 14, lineHeight: 16 },
  divider: { flexDirection: "row", alignItems: "center", gap: 10 },
  line: { flex: 1, height: 1, backgroundColor: COLORS.border },
  orText: { color: COLORS.muted, fontFamily: FONTS.semibold, fontSize: 12 },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    backgroundColor: COLORS.panel2,
    color: COLORS.text,
    fontFamily: FONTS.regular,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  error: { color: COLORS.bad, fontFamily: FONTS.medium, fontSize: 12.5 },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: "center",
  },
  primaryBtnText: { color: COLORS.accentText, fontFamily: FONTS.bold, fontSize: 14.5 },
  disabled: { opacity: 0.45 },
});
