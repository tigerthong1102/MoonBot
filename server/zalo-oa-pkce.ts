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

/** Pending authorizations are process-local and bound to the caller's authenticated owner session. */
export function createZaloOaAuthorizationAttempts(now = Date.now) {
  type Attempt = ReturnType<typeof newZaloOaAuthorization>;
  const attempts = new Map<string, { value: Attempt; timer: ReturnType<typeof setTimeout> }>();
  function remove(owner: string) {
    const entry = attempts.get(owner);
    if (entry) clearTimeout(entry.timer);
    attempts.delete(owner);
  }
  function prune(time: number) {
    for (const [owner, entry] of attempts) if (time >= entry.value.expires) remove(owner);
  }
  return {
    start(owner: string) {
      if (!owner || owner.length > 256) throw new Error("invalid-owner");
      const time = now();
      if (!Number.isSafeInteger(time) || time < 0) throw new Error("invalid-time");
      prune(time);
      if (!attempts.has(owner) && attempts.size >= 64) throw new Error("capacity");
      const attempt = newZaloOaAuthorization(time);
      remove(owner);
      const timer = setTimeout(() => remove(owner), 600_000);
      timer.unref();
      attempts.set(owner, { value: attempt, timer });
      return { state: attempt.state, challenge: attempt.challenge, expires: attempt.expires };
    },
    consume(owner: string, params: URLSearchParams) {
      const time = now();
      if (!Number.isSafeInteger(time) || time < 0) return;
      prune(time);
      const attempt = attempts.get(owner)?.value;
      if (!attempt) return;
      const callback = parseZaloOaCallback(params, attempt.state, attempt.expires, time);
      if (!callback) return;
      remove(owner);
      return { ...callback, verifier: attempt.verifier };
    },
    cancel: remove,
    clear() { for (const owner of attempts.keys()) remove(owner); },
  };
}
