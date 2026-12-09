import { digest, Fault } from "./ledger.mjs";
import { openAITextContract } from "./mobile-openai-direct.mjs";

const maxBody = 2 * 1024 * 1024;
const maxFrame = 192 * 1024;
const unavailable = () => new Fault(409, "openai_direct_unavailable");
const uncertain = () => new Fault(503, "openai_direct_outcome_unknown");

function cancel(body) {
  if (body) void body.cancel().catch(() => {});
}

async function consume(response, contract, check, onDelta, signal) {
  const type = response.headers.get("content-type") ?? "";
  const length = response.headers.get("content-length");
  if (response.status !== 200 || response.redirected || (response.url && response.url !== contract.request.endpoint) ||
      !/^text\/event-stream(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type) ||
      (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBody))) throw uncertain();

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  const line = Buffer.alloc(maxFrame);
  let used = 0, frame = 0, total = 0, chunks = 0, events = 0;
  const data = [];
  let released = false;
  const stop = () => {
    if (released) return;
    released = true;
    cancel(reader);
    reader.releaseLock();
  };
  signal.addEventListener("abort",stop,{once:true});
  try {
    while (true) {
      const part = await reader.read();
      check();
      if (part.done || !(part.value instanceof Uint8Array) || ++chunks > 65536 ||
          (total += part.value.byteLength) > maxBody) throw uncertain();
      for (const byte of part.value) {
        if (++frame > maxFrame) throw uncertain();
        if (byte !== 10) {
          line[used++] = byte;
          continue;
        }
        if (used && line[used-1] === 13) used--;
        const field = decoder.decode(line.subarray(0,used));
        used = 0;
        if (field.includes("\r")) throw uncertain();
        if (field.startsWith(":")) continue;
        if (field.startsWith("data:")) {
          data.push(field.slice(field[5] === " " ? 6 : 5));
          continue;
        }
        if (field !== "") throw uncertain();
        frame = 0;
        if (!data.length) continue;
        if (++events > 16384) throw uncertain();
        check();
        const event = contract.accept(data.join("\n"));
        data.length = 0;
        if (event.kind === "complete") return event;
        if (event.kind === "delta") {
          const interrupted = Promise.withResolvers();
          const abort = () => interrupted.reject(signal.reason);
          signal.addEventListener("abort",abort,{once:true});
          try {
            await Promise.race([interrupted.promise,Promise.resolve().then(() => {
              signal.throwIfAborted();
              return onDelta(event,signal);
            })]);
          } finally {
            signal.removeEventListener("abort",abort);
          }
          check();
        }
      }
    }
  } finally {
    signal.removeEventListener("abort",stop);
    stop();
  }
}

// A dispatched request may incur charges even if no response arrives. Never retry or expose upstream errors.
export async function sendOpenAIText({config,current,messages,admittedFingerprint,key,project,http,onDelta,observeEvidence,signal,timeoutMs=90000}) {
  let contract;
  try {
    if (project !== undefined && (typeof project !== "string" || !/^proj_[A-Za-z0-9_-]{1,100}$/.test(project))) throw unavailable();
    if (typeof http !== "function" || typeof onDelta !== "function" || !(signal instanceof AbortSignal) ||
        signal.aborted || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 90000 ||
        typeof key !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(key) || digest(key) !== current.keyHash) throw unavailable();
    contract = openAITextContract(config,current,messages,admittedFingerprint,observeEvidence);
  } catch {
    throw unavailable();
  }
  const controller = new AbortController();
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(),timeoutMs);
  const abort = () => controller.abort();
  signal.addEventListener("abort",abort,{once:true});
  const check = () => {
    if (signal.aborted || controller.signal.aborted || performance.now() >= deadline) throw uncertain();
  };
  const stopped = new Promise((_,reject) => controller.signal.addEventListener("abort",() => {
    reject(uncertain());
  },{once:true}));
  async function run() {
    check();
    const response = await http(contract.request.endpoint,{
      method:"POST",redirect:"error",credentials:"omit",cache:"no-store",signal:controller.signal,
      headers:{...(project ? {"OpenAI-Project":project} : {}),authorization:"Bearer " + key,"content-type":"application/json",accept:"text/event-stream"},
      body:contract.request.body,
    });
    try {
      check();
      const result = await consume(response,contract,check,onDelta,controller.signal);
      check();
      return result;
    } finally {
      cancel(response?.body);
    }
  }
  try {
    return await Promise.race([run(),stopped]);
  } catch {
    throw uncertain();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",abort);
    controller.abort();
  }
}
