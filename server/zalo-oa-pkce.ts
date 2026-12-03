import { createHash, randomInt, timingSafeEqual } from "node:crypto";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const id = /^[0-9]{1,32}$/;
const stateFormat = /^[A-Za-z0-9]{43}$/;
const authorizationCode = /^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,2048}$/u;

export function newZaloOaAuthorization(now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - 600_000) throw new Error("invalid-time");
  const randomString = (length: number) => Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join("");
  let verifier: string;
  do { verifier = randomString(43); } while (!/[A-Z]/.test(verifier) || !/[a-z]/.test(verifier) || !/[0-9]/.test(verifier));
  const state = randomString(43);
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, state, challenge, expires: now + 10 * 60_000 };
}

/** The caller must atomically consume the stored state before exchanging the one-use code. */
export function parseZaloOaCallback(params: URLSearchParams, expectedState: string, expires: number, now = Date.now()) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(expires) || now < 0 || now >= expires || !stateFormat.test(expectedState)) return;
  const states = params.getAll("state"), codes = params.getAll("code"), accounts = params.getAll("oa_id");
  if (states.length !== 1 || codes.length !== 1 || accounts.length !== 1 || params.has("error") ||
      !stateFormat.test(states[0]) || !authorizationCode.test(codes[0]) || !id.test(accounts[0])) return;
  const supplied = Buffer.from(states[0]), expected = Buffer.from(expectedState);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return;
  return { code: codes[0], accountId: accounts[0] };
}
