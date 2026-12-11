import { execFile, spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, realpath, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { removeZaloLocalDirectoryAsync } from "./zalo-owner-local-cleanup.ts";
import { llama32Stop, llama32Template, stockLlama32Profile } from "./zalo-owner-llama32-profile.ts";

let claimed = false;

async function verifyRunner(app: string, signal: AbortSignal) {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("local-only-unavailable");
  const pending = [app];
  while (pending.length) {
    signal.throwIfAborted();
    const path = pending.pop()!, info = await lstat(path);
    if (info.isSymbolicLink()) {
      const target = await realpath(path);
      if (!target.startsWith(`${app}/`)) throw new Error("local-only-unavailable");
    } else {
      if ((info.uid !== 0 && info.uid !== uid) || (info.mode & 0o022) !== 0) throw new Error("local-only-unavailable");
      if (info.isDirectory()) for (const entry of await readdir(path)) pending.push(join(path, entry));
      else if (!info.isFile()) throw new Error("local-only-unavailable");
    }
  }
  await promisify(execFile)("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=anchor apple generic and certificate leaf[subject.OU] = \"3MU9H2V9Y9\" and identifier \"com.electron.ollama\"", app],
    { windowsHide: true, timeout: 30_000, maxBuffer: 4096, signal });
}

async function resolveModel(home: string, model: string) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}(?::[a-z0-9][a-z0-9._-]{0,63})?$/.test(model)) throw new Error("local-only-unavailable");
  const [name, tag = "latest"] = model.split(":");
  const root = join(home, ".ollama", "models");
  const manifest = join(root, "manifests", "registry.ollama.ai", "library", name, tag);
  for (const dir of [home, join(home, ".ollama"), root, join(root, "blobs"), join(root, "manifests"),
    join(root, "manifests", "registry.ollama.ai"), join(root, "manifests", "registry.ollama.ai", "library"), dirname(manifest)]) {
    const info = await stat(dir);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0 || await realpath(dir) !== dir) throw new Error("local-only-unavailable");
  }
  const info = await stat(manifest);
  if (!info.isFile() || info.size > 65_536 || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0 || await realpath(manifest) !== manifest) throw new Error("local-only-unavailable");
  const data: unknown = JSON.parse(await readFile(manifest, "utf8"));
  if (!data || typeof data !== "object" || !Array.isArray((data as { layers?: unknown }).layers)) throw new Error("local-only-unavailable");
  const layers = (data as { layers: Array<{ mediaType?: unknown; digest?: unknown }> }).layers;
  const models = layers.filter(layer => layer?.mediaType === "application/vnd.ollama.image.model");
  if (models.length !== 1) throw new Error("local-only-unavailable");
  const extra = layers.some(layer => !layer || !["application/vnd.ollama.image.model", "application/vnd.ollama.image.license"].includes(String(layer.mediaType)));
  const stockLlama = extra && await stockLlama32Profile(root, layers);
  if (extra && !stockLlama) throw new Error("local-only-unavailable");
  const digest = models[0].digest;
  if (typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error("local-only-unavailable");
  const blob = join(root, "blobs", digest.replace(":", "-")), blobInfo = await stat(blob);
  if (!blobInfo.isFile() || blobInfo.uid !== process.getuid?.() || (blobInfo.mode & 0o022) !== 0 || await realpath(blob) !== blob) throw new Error("local-only-unavailable");
  return { blob, stockLlama };
}

export async function resolveZaloLocalModel(home: string, model: string) { return (await resolveModel(home, model)).blob; }

async function send(socketPath: string, path: string, data: object | undefined, signal: AbortSignal) {
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ socketPath, path, method: data ? "POST" : "GET", signal,
      headers: data ? { "content-type": "application/json" } : undefined }, res => {
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 262_144) req.destroy(new Error("response-too-large")); else chunks.push(chunk); });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject); req.end(data ? JSON.stringify(data) : undefined);
  });
}

export async function startZaloLocalServer(signal: AbortSignal, model: string): Promise<{ url: string; request?: typeof fetch; close: () => Promise<void> }> {
  if (claimed) throw new Error("local-server-busy");
  claimed = true;
  let started = false, dir: string | undefined;
  try {
    signal.throwIfAborted();
    if (process.platform !== "darwin") throw new Error("local-only-unavailable");
    if (process.env.OLLAMA_MODELS) throw new Error("local-only-unavailable");
    const { blob, stockLlama } = await resolveModel(homedir(), model);
    const base = "/private/tmp", tmpInfo = await stat(base), privateInfo = await stat("/private");
    if (await realpath(base) !== base || tmpInfo.uid !== 0 || (tmpInfo.mode & 0o1000) === 0 || privateInfo.uid !== 0 || (privateInfo.mode & 0o022) !== 0) throw new Error("local-only-unavailable");
    dir = await realpath(await mkdtemp(join(base, "sb-zalo-")));
    const statDir = await stat(dir), socket = join(dir, "model.sock");
    if ((statDir.mode & 0o777) !== 0o700 || statDir.uid !== process.getuid?.()) throw new Error("local-only-unavailable");
    const app = join(dir, "Ollama.app");
    await promisify(execFile)("/bin/cp", ["-cR", "/Applications/Ollama.app", app], { windowsHide: true, timeout: 30_000, maxBuffer: 4096, signal });
    await verifyRunner(app, signal);
    const runner = join(app, "Contents/Resources/llama-server");
    if (await realpath(runner) !== runner) throw new Error("local-only-unavailable");
    const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const supervisor = fileURLToPath(new URL(`./zalo-owner-ollama-supervisor.${ext}`, import.meta.url));
    const child = spawn(process.execPath, ["--experimental-strip-types", supervisor], { windowsHide: true, env: {
      ELECTRON_RUN_AS_NODE: "1", PATH: "/usr/bin:/bin", HOME: homedir(), ZALO_LOCAL_RUNNER: runner,
      ZALO_LOCAL_MODEL: blob, ZALO_LOCAL_SOCKET: socket, ZALO_LOCAL_DIR: dir, ...(stockLlama ? { ZALO_LOCAL_TEMPLATE: llama32Template } : {}) }, stdio: ["pipe", "ignore", "pipe"] });
    started = true; child.on("error", () => {});
    const runnerEnded = new AbortController();
    child.stderr.once("data", () => runnerEnded.abort());
    child.stderr.on("error", () => runnerEnded.abort());
    let isClosed = false;
    const closed = new Promise<void>(resolve => child.once("close", () => { isClosed = true; claimed = false; resolve(); }));
    const wait = async (ms: number) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([closed, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]);
      if (timer) clearTimeout(timer);
    };
    const close = async () => {
      if (!isClosed) { child.stdin.end(); await wait(4000); }
      if (!isClosed) { child.kill("SIGKILL"); await wait(2000); }
      if (isClosed) await removeZaloLocalDirectoryAsync(dir!);
    };
    try {
      let ready = false; const startup = AbortSignal.any([signal, runnerEnded.signal, AbortSignal.timeout(30_000)]);
      while (!ready && !startup.aborted && !isClosed) {
        try { ready = (await send(socket, "/health", undefined, startup)).status === 200; } catch { ready = false; }
        if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!ready || signal.aborted || runnerEnded.signal.aborted || isClosed) throw new Error("local-only-unavailable");
      const request: typeof fetch = async (_url, init) => {
        if (runnerEnded.signal.aborted || isClosed) throw new Error("local-only-unavailable");
        if (!init?.signal || typeof init.body !== "string") throw new Error("invalid-request");
        const input = JSON.parse(init.body) as { prompt?: unknown; system?: unknown; options?: { num_predict?: unknown } };
        if (typeof input.prompt !== "string" || (input.system !== undefined && typeof input.system !== "string") || typeof input.options?.num_predict !== "number") throw new Error("invalid-request");
        const messages = [...(input.system ? [{ role: "system", content: input.system }] : []), { role: "user", content: input.prompt }];
        const result = await send(socket, "/v1/chat/completions", { model: "local", stream: false, max_tokens: input.options.num_predict, messages,
          ...(stockLlama ? { stop: llama32Stop } : {}) }, init.signal);
        const parsed = JSON.parse(result.body) as { error?: { message?: unknown }; choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }> };
        if (result.status !== 200) return Response.json({ error: typeof parsed.error?.message === "string" ? parsed.error.message : "unavailable" }, { status: result.status });
        return Response.json({ response: parsed.choices?.[0]?.message?.content, done: true, done_reason: parsed.choices?.[0]?.finish_reason });
      };
      return { url: "http://zalo-local.invalid/api/generate", request, close };
    } catch (error) { await close(); throw error; }
  } catch (error) {
    if (!started) { claimed = false; if (dir) await removeZaloLocalDirectoryAsync(dir); }
    throw error;
  }
}
