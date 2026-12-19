import { normalizeControlPlaneURL } from "../../electron/control-plane-client.mjs";

// The operator supplies the account issuer. A missing setting must never pick a public fallback.
export function pilotAccountOrigin(value) {
  const origin = normalizeControlPlaneURL(value);
  if (!origin.startsWith("https://")) return "";
  const host = new URL(origin).hostname.replace(/\.+$/, "");
  if (/(^|\.)(?:openmausbot\.com|mausbot\.(?:com|cloud|page))$/.test(host)) return "";
  return origin;
}
