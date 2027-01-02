import { createOTP } from "@better-auth/utils/otp";
import {
  constantTimeEqual, generateRandomString, makeSignature,
  symmetricDecrypt, symmetricEncrypt,
} from "better-auth/crypto";

export { constantTimeEqual, generateRandomString, hashPassword, verifyPassword } from "better-auth/crypto";
export { z } from "zod";

export function digest(env: Env, ...parts: string[]) {
  return makeSignature(JSON.stringify(["startupbot-security-v1", ...parts]), env.BETTER_AUTH_SECRET);
}

export async function recoveryCodes(env: Env, userId: string) {
  const backupCodes = Array.from({ length: 10 }, () => generateRandomString(16, "a-z", "0-9"));
  const hashes = await Promise.all(backupCodes.map(code => digest(env, "backup", userId, code)));
  return { backupCodes, backups: JSON.stringify(hashes) };
}

export async function authenticatorSetup(env: Env, userId: string, email: string) {
  const secret = generateRandomString(32);
  const totpURI = createOTP(secret).url("StartupBot", email);
  const key = await digest(env, "totp", userId);
  const sealed = await symmetricEncrypt({ key, data: secret });
  return { totpURI, sealed };
}

export async function enrollment(env: Env, userId: string, email: string) {
  return { ...await authenticatorSetup(env, userId, email), ...await recoveryCodes(env, userId) };
}

export async function matchingCounter(env: Env, userId: string, sealed: string, code: string) {
  if (!/^\d{6}$/.test(code)) return -1;
  const key = await digest(env, "totp", userId);
  const otp = createOTP(await symmetricDecrypt({ key, data: sealed }));
  const now = Math.floor(Date.now() / 30_000);
  let match = -1;
  for (const counter of [now - 1, now, now + 1]) {
    if (constantTimeEqual(code, await otp.hotp(counter))) match = counter;
  }
  return match;
}
