import { normalizeIMessageAddress } from "../../shared/imessage.ts";
import type { PhotonLine } from "./photon.ts";

export function lineCanReply(line: PhotonLine, peer: string, allowFallback = false): boolean {
  const address = normalizeIMessageAddress(peer);
  if (!address || address === line.number) return false;
  return line.kind === "shared" ? address === line.peer : line.kind === "dedicated" && (address.includes("@") || allowFallback === true);
}
