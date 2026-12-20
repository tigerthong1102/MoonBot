import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { storage } from "./company.mjs";
import { renderStatus } from "./status.mjs";
import { recordChange } from "./owner-status.mjs";

// Opened only by the local portfolio owner. Serve one private profile, no broker or model tools.
export async function openStatus(store) {
  const base = "/" + randomUUID() + "/";
  const nonce = randomUUID();
  let origin;
  const server = createServer(async (req, res) => {
    const done = (code, body = "", type = "text/plain") => {
      res.writeHead(code, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
          nonce +
          "'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      });
      res.end(body);
    };
    try {
      if (!origin || req.headers.host !== origin.slice(7) || !req.url.startsWith(base)) return done(404);
      const file = req.url.slice(base.length);
      if (
        req.method === "GET" &&
        /^\d{4}-\d\d-\d\d_(research|book|close)\.json$/.test(file) &&
        store.has(file)
      )
        return done(200, JSON.stringify(store.get(file), null, 2), "application/json");
      if (file !== "") return done(404);
      if (req.method === "GET")
        return done(
          200,
          renderStatus(store, true).replace("<script>", '<script nonce="' + nonce + '">'),
          "text/html",
        );
      if (
        req.method !== "POST" ||
        req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/x-www-form-urlencoded"
      )
        return done(403);
      let text = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        text += part;
        if (text.length > 12000) return done(413);
      }
      const data = new URLSearchParams(text);
      if (new Set(data.keys()).size !== data.size) return done(400);
      const entry = { ticker: "", ...Object.fromEntries(data) };
      if (!/^(0|[1-9]\d*)$/.test(entry.version)) return done(400);
      entry.version = Number(entry.version);
      recordChange(store, entry);
      try {
        store.write("status.html", renderStatus(store));
      } catch {
        return done(500, "Đã lưu. Chưa cập nhật bản tĩnh. Mở lại Status để kiểm tra.");
      }
      res.setHeader("Location", base);
      return done(303);
    } catch {
      return done(
        409,
        "Không thể hoàn tất. Kiểm tra mã và nội dung, đợi Ken ghi sổ rồi tải lại Status để xem phiên bản mới.",
      );
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  return { server, url: origin + base };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, url } = await openStatus(storage(process.env.KEN_FUND));
  execFile("/usr/bin/open", [url], (err) => {
    if (err) server.close();
  });
  console.log("Status đang mở trên máy này. Nhấn Control-C để đóng.");
}
