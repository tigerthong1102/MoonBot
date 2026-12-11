import { randomUUID } from "node:crypto";
import type { Notification, NotificationLogEntry } from "../../shared/notification.ts";
import { insertNotificationLog, withCommandReceipt } from "../message-db.ts";

export function logCheckWorkNotice(notification: Notification, recoveryId: string): NotificationLogEntry | null {
  const entry: NotificationLogEntry = { ...notification, id: randomUUID(), at: Date.now(), read: false };
  const receipt = withCommandReceipt("check-work.done", recoveryId, () => {
    insertNotificationLog(entry);
    return "null";
  }, entry.at);
  return receipt.replayed ? null : entry;
}
