import { once } from "node:events";
import { phonePairingLink } from "../../packages/phone-protocol/src/pairing-link.ts";
import { connectPreview } from "./connector.mjs";

// A single isolated owner fixture only. Never read a token from a renderer or a public API.
export async function openPhonePreview({ origin, key, target, stillAllowed, stopAt, openPairing, cancelPairing }) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "https:" || !stillAllowed()) throw Error("HTTPS required");
  const state = await openPairing({ cloudDesktopAccess: false, browserControlAccess: false });
  const invite = state.pairing?.token;
  if (!invite) throw Error("No open pairing");
  let connection;
  try {
    if (!state.enabled || state.e2e?.enabled || state.devices.length || Object.values(state.routes ?? {}).some(r => r.on)
      || !stillAllowed() || !(state.pairing.expiresAt > Date.now())) throw Error("An isolated fixture is required");
    const link = phonePairingLink({ address: origin, token: invite, secretPublicKey: state.secretPublicKey,
      endpoints: [{ kind: "hosted", url: origin, priority: 0 }] });
    if (!link) throw Error("Invalid link");
    connection = connectPreview({ origin, key, target, invite, stopAt, stillAllowed });
    await once(connection.ws, "open", { signal: AbortSignal.timeout(11000) });
    if (!stillAllowed() || Date.now() >= state.pairing.expiresAt) throw Error("Pairing expired");
    const cancel = () => { void Promise.resolve().then(() => cancelPairing(invite)).catch(() => {}); };
    connection.ws.once("close", cancel);
    return { link, expiresAt: state.pairing.expiresAt, stop: connection.stop };
  } catch {
    connection?.stop();
    await cancelPairing(invite);
    throw Error("Preview unavailable");
  }
}
