import { useEffect } from "react";
import { useFamilyData } from "./useFamilyData";

/** Posted by `pwa/public/sw.js` (`BORROW_CLICK_MESSAGE`) when a borrow notification is tapped. */
export const BORROW_NOTIFICATION_CLICK = "moo:borrow-notification-click";

/**
 * A tapped borrow notification brings an open window forward without reloading it, so the service
 * worker posts a message: show the borrow page and fetch the requests again — a fresh read, never one
 * already under way, whose answer could predate the notification. Only a message from this page's
 * own origin with exactly that type counts. Call it inside `FamilyDataProvider`.
 */
export function useBorrowNotificationClick(
  navigate: (page: "borrow") => void,
): void {
  const { refreshBorrowRequests } = useFamilyData();

  useEffect(() => {
    // Absent in jsdom, in an insecure context and in browsers without service workers.
    const container: ServiceWorkerContainer | undefined =
      navigator.serviceWorker;
    if (!container) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      if (!isBorrowClick(event.data)) return;
      navigate("borrow");
      void refreshBorrowRequests({ fresh: true });
    };
    container.addEventListener("message", onMessage);
    return () => container.removeEventListener("message", onMessage);
  }, [navigate, refreshBorrowRequests]);
}

function isBorrowClick(data: unknown): boolean {
  if (typeof data !== "object" || data === null) return false;
  return (data as Record<string, unknown>).type === BORROW_NOTIFICATION_CLICK;
}
