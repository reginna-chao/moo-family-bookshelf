import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/api/client";
import {
  getDeviceSubscription,
  getPushSupport,
  releaseDevicePush,
  subscriptionUsesKey,
} from "@/utils/devicePush";
import { clearPushMarker, readPushMarker } from "@/utils/pushMarker";
import { enableDevicePush, type DevicePushOutcome } from "./enableDevicePush";

export type BorrowNotificationStatus =
  | "loading"
  | "unsupported"
  | "needs-install"
  | "not-configured"
  | "load-failed"
  | "denied"
  | "off"
  | "on"
  | "busy";

export interface UseBorrowNotificationsResult {
  status: BorrowNotificationStatus;
  /** One line about the last failed switch; `""` when there is none. */
  error: string;
  enable: () => void;
  disable: () => void;
}

/**
 * The 借閱通知 switch of this device. The server's key is read on mount, so a
 * click's first await is the permission prompt (Safari wants it inside the
 * gesture). `on` needs this user's marker for the device's current
 * subscription, made with the server's current key.
 */
export function useBorrowNotifications(
  apiClient: ApiClient,
  userId: string,
): UseBorrowNotificationsResult {
  const [status, setStatus] = useState<BorrowNotificationStatus>("loading");
  const [error, setError] = useState("");
  const keyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readStatus(apiClient, userId).then((result) => {
      if (cancelled) return;
      keyRef.current = result.key;
      setStatus(result.status);
    });
    return () => {
      cancelled = true;
    };
  }, [apiClient, userId]);

  const settle = useCallback((work: Promise<DevicePushOutcome>) => {
    setError("");
    setStatus("busy");
    void work.then((outcome) => {
      if (!mountedRef.current) return;
      setStatus(outcome.status);
      setError(outcome.error);
    });
  }, []);

  const enable = useCallback(() => {
    const key = keyRef.current;
    if (key !== null) settle(enableDevicePush(apiClient, userId, key));
  }, [apiClient, userId, settle]);

  const disable = useCallback(() => {
    settle(disableDevicePush(apiClient, userId));
  }, [apiClient, userId, settle]);

  return { status, error, enable, disable };
}

/** The switch's state on mount; `key` is the server's public key when it has one. */
async function readStatus(
  apiClient: ApiClient,
  userId: string,
): Promise<{ status: BorrowNotificationStatus; key: string | null }> {
  const support = getPushSupport();
  if (support !== "supported") return { status: support, key: null };
  let key: string;
  try {
    const config = await apiClient.push.getConfig(userId);
    if (!config) return { status: "not-configured", key: null };
    key = config.vapidPublicKey;
  } catch {
    return { status: "load-failed", key: null };
  }
  if (Notification.permission === "denied") return { status: "denied", key };
  return { status: (await isDeviceOn(userId, key)) ? "on" : "off", key };
}

async function isDeviceOn(userId: string, key: string): Promise<boolean> {
  try {
    const sub = await getDeviceSubscription();
    const marker = readPushMarker(userId);
    if (!sub || !marker) return false;
    return marker.endpoint === sub.endpoint && subscriptionUsesKey(sub, key);
  } catch {
    return false;
  }
}

/** Tell the server (a failure is ignored: the unsubscribed endpoint stops working anyway), then
 *  unsubscribe this device and drop the marker. */
async function disableDevicePush(
  apiClient: ApiClient,
  userId: string,
): Promise<DevicePushOutcome> {
  const endpoint =
    readPushMarker(userId)?.endpoint ??
    (await getDeviceSubscription().catch(() => null))?.endpoint;
  if (endpoint) {
    await apiClient.push.remove(userId, endpoint).catch(() => undefined);
  }
  await releaseDevicePush();
  clearPushMarker(userId);
  return { status: "off", error: "" };
}
