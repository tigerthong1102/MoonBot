// Private loopback bridge. Terminate TLS at the trusted reverse proxy, never expose clamd.
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { pathToFileURL } from "node:url";

const maxSize = 100_000_000;
const maxAge = 72 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

async function command(path, signal, request, size) {
  const socket = createConnection({ path, signal });
  // An engine disconnect during an HTTP read must also fail closed.
  socket.on("error", () => {});
  try {
    await once(socket, "connect");
    if (request) {
      socket.write("zINSTREAM\0");
      let seen = 0;
      for await (const bytes of request) {
        seen += bytes.length;
        if (seen > size || socket.destroyed) throw Error("Incomplete scan");
        const header = Buffer.alloc(4);
        header.writeUInt32BE(bytes.length);
        socket.write(header);
        if (!socket.write(bytes)) await once(socket, "drain", { signal });
      }
      if (!request.complete || seen !== size) throw Error("Incomplete scan");
      socket.write(Buffer.alloc(4));
    } else {
      socket.write("zVERSION\0");
    }
    let value = "";
    for await (const data of socket) {
      value += data.toString("utf8");
      if (value.length > 1024) break;
      if (value.endsWith("\0")) return value.slice(0, -1);
    }
    throw Error("No verdict");
  } finally {
    socket.destroy();
  }
}

async function scan(path, signal, req, size) {
  const version = await command(path, signal);
  const stamp = /^ClamAV [^/]+\/\d+\/(.+)$/.exec(version)?.[1];
  const age = Date.now() - Date.parse(stamp ?? "");
  if (!Number.isFinite(age) || age < -3600000 || age > maxAge) return 503;
  const verdict = await command(path, signal, req, size);
  if (verdict === "stream: OK") return 204;
  return /^stream: [^\0\r\n]+ FOUND$/.test(verdict) ? 422 : 503;
}

export function createScanner({ INBOX_SCAN_TOKEN: token, CLAMD_SOCKET: path }) {
  if (!token || !/^[!-~]{32,256}$/.test(token) || !path?.startsWith("/")) throw Error("Invalid scanner configuration");
  const expected = Buffer.from("Bearer " + token);
  let active = 0;
  return createServer({ requestTimeout: 40000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    const finish = (status) => {
      if (status !== 204) res.setHeader("connection", "close");
      res.writeHead(status).end();
    };
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return finish(401);
    const id = req.headers["x-scan-id"];
    const size = Number(req.headers["x-scan-size"]);
    if (req.method !== "POST" || req.url !== "/scan" || !uuid.test(id) ||
        req.headers["content-type"] !== "application/octet-stream" || req.headers["content-encoding"] ||
        !Number.isSafeInteger(size) || size < 1 || size > maxSize) return finish(400);
    res.setHeader("x-scan-id", id);
    if (active >= 2) return finish(503);
    active++;
    const controller = new AbortController();
    const stop = () => { controller.abort(); req.destroy(); };
    const timer = setTimeout(stop, 40000);
    res.once("close", stop);
    try {
      finish(await scan(path, controller.signal, req, size));
    } catch {
      if (!res.destroyed && !res.headersSent) finish(503);
    } finally {
      clearTimeout(timer);
      res.removeListener("close", stop);
      active--;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createScanner(process.env).listen(Number(process.env.PORT || 8789), "127.0.0.1");
}
