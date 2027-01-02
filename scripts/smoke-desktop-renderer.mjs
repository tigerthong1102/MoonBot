import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function location(frame) {
  const asset = frame.url?.match(/\/assets\/([^/?#]+\.js)(?:[?#]|$)/)?.[1];
  return {
    asset: asset && createHash("sha256").update(asset).digest("hex").slice(0, 12),
    line: frame.lineNumber,
    column: frame.columnNumber,
  };
}

function errorType(name) {
  return /^(TypeError|ReferenceError|SyntaxError|RangeError|Error|DOMException)$/.test(name) ? name : "unknown";
}

async function recordCause(entry, objectId, cdp) {
  const properties = await cdp("Runtime.getProperties", { objectId, ownProperties: true, generatePreview: false });
  const cause = properties.result?.find(item => item.name === "cause" && item.isOwn !== false)?.value;
  if (cause?.subtype !== "error") return;
  const stack = [];
  for (const frame of (cause.description ?? "").split("\n").slice(1, 24)) {
    const match = frame.match(/^\s+at .*?\/assets\/([\w.-]+\.js):(\d+):(\d+)\)?$/);
    if (!match) continue;
    stack.push(location({ url: "/assets/" + match[1], lineNumber: Number(match[2])-1, columnNumber: Number(match[3])-1 }));
    if (stack.length === 5) break;
  }
  entry.cause = { type: errorType(cause.className), stack };
}

export function recordRendererError(errors, message, cdp, step) {
  if (message.method === "Inspector.targetCrashed") errors.push({ kind: "renderer-crash" });
  if (message.method !== "Runtime.exceptionThrown") return;
  const details = message.params?.exceptionDetails ?? {};
  const entry = {
    kind: "exception",
    at: message.params?.timestamp,
    type: errorType(details.exception?.className),
    site: location(details),
    stack: details.stackTrace?.callFrames?.slice(0, 5).map(location),
  };
  if (/^(?:smoke-[a-z-]+|desktop-account-smoke)\.mjs:\d+:\d+$/.test(step)) entry.step = step;
  errors.push(entry);
  if (cdp && details.exception?.objectId) {
    return recordCause(entry, details.exception.objectId, cdp).catch(() => { entry.causeUnavailable = true; });
  }
}

export function messageLayout(messageId, filename) {
  const bubble = document.querySelector(`[data-citation-source="${CSS.escape(messageId)}"]`)?.closest('[data-look="user-bubble"]');
  if (!bubble) return null;
  const row = bubble.parentElement;
  const time = row.querySelector(":scope > span");
  const actions = row.querySelector(':scope > [data-testid="message-actions"]');
  const file = [...bubble.querySelectorAll("section span")].find(node =>
    node.textContent.trim().normalize() === filename.normalize() && node.getClientRects().length);
  if (!time?.textContent.trim() || !actions || !file) return null;
  const bounds = row.getBoundingClientRect();
  return [time, actions, bubble, file].map(node => {
    if (!node.getClientRects().length) return node === time && matchMedia("(hover: none), (pointer: coarse)").matches;
    const rect = node.getBoundingClientRect();
    return getComputedStyle(node).visibility === "visible" && rect.width > 0 && rect.height > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
  });
}

export async function captureHandoff({ cdp, evaluate, until, messageId, filename }) {
  const layout = await until(() => evaluate(`(${messageLayout})(${JSON.stringify(messageId)},${JSON.stringify(filename)})`), "the file message, timestamp and actions");
  assert.deepEqual(layout, [true, true, true, true], "The timestamp, actions and attachment must fit the chat row");
  return cdp("Page.captureScreenshot", { format: "png" });
}
