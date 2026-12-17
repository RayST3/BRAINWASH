import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "./api/client";

const PREF_KEY = "savant.notificationsEnabled";
const CHANNEL_ID = "brainwash-reels";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export function isExpoGoAndroid() {
  return Platform.OS === "android" && Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

export async function getNotificationsEnabled() {
  try {
    const raw = await AsyncStorage.getItem(PREF_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

export async function setNotificationsEnabled(enabled) {
  try {
    await AsyncStorage.setItem(PREF_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

export async function ensureNotificationChannel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "BRAINWASH Reels & Replies",
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 180, 100, 180],
    lightColor: "#F4F4F6",
    sound: "default",
  });
}

export async function registerForNotifications() {
  try {
    await ensureNotificationChannel();
    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== "granted") {
      const requested = await Notifications.requestPermissionsAsync();
      finalStatus = requested.status;
    }
    if (finalStatus !== "granted") {
      return { granted: false, mode: "denied", token: "" };
    }

    if (isExpoGoAndroid()) {
      return { granted: true, mode: "local", token: "" };
    }

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? "";
    if (!projectId) {
      return { granted: true, mode: "local", token: "" };
    }

    const tokenRes = await Notifications.getExpoPushTokenAsync({ projectId });
    const token = tokenRes?.data || "";
    if (token) {
      await api.registerPushToken(token, Platform.OS, Device.modelName || "");
      return { granted: true, mode: "remote", token };
    }
    return { granted: true, mode: "local", token: "" };
  } catch {
    return { granted: true, mode: "local", token: "" };
  }
}

export async function sendLocalNotification(title, body, data = {}) {
  try {
    await ensureNotificationChannel();
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data,
        sound: "default",
      },
      trigger: null,
    });
  } catch {
    // ignore if notification permission isn't granted
  }
}

export function subscribeNotificationTaps(onNavigate) {
  const sub = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response?.notification?.request?.content?.data || {};
    onNavigate?.(data);
  });
  return () => sub.remove();
}

export function buildSseNotificationPayload(event) {
  if (!event || !event.type) return null;
  switch (event.type) {
    case "curriculum_ready": {
      const total = Number(event.topic_count || event.topics?.length || 0);
      const queued = Number(event.queued_count || 0);
      const body = total
        ? `${total} topics mapped — generating first ${queued || 4} reels`
        : "Finished reading — generating reels";
      return { title: "Finished reading", body, data: { type: "curriculum_ready" } };
    }
    case "reel_ready": {
      return {
        title: "New reel ready",
        body: event.title || "Tap to watch in Feed",
        data: { type: "reel_ready", bundle_id: event.bundle_id || event.topic_id },
      };
    }
    case "comment_reply": {
      return {
        title: "Savant answered a comment",
        body: `${event.title || "Reel"}: ${event.answer || "New reply"}`,
        data: { type: "comment_reply", bundle_id: event.bundle_id },
      };
    }
    case "dm_reply": {
      return {
        title: "Savant replied in DMs",
        body: event.answer || "New message in DMs",
        data: { type: "dm_reply", thread_id: event.thread_id },
      };
    }
    default:
      return null;
  }
}
