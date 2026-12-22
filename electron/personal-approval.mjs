import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// This pilot profile is provisioned offline. The key is never exposed to the
// renderer or returned by the account service. Never accept a plaintext store.
export function signPersonalApproval(directory, storage, confirmation) {
  if (process.platform !== "darwin" || !storage.isEncryptionAvailable()) throw Error("conflict");
  const sealed = readFileSync(join(directory, "personal-approval-v1.bin"));
  const signer = createPrivateKey(storage.decryptString(sealed));
  if (signer.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw Error("conflict");
  const time = String(Math.floor(Date.now() / 1000));
  const data = Buffer.from("startupbot-personal-v1:" + time + ":" + confirmation);
  return {time, signature: sign("sha256", data, signer).toString("base64")};
}
