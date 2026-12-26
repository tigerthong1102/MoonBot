import WebSocket, { type ClientOptions } from "ws";
import { z } from "zod";
import { normalizeIMessageAddress } from "../../shared/imessage.ts";
import { PHOTON_VERSION, PhotonError, projectId, spaceId, type PhotonHttp } from "./photon-http.ts";
import type { PhotonLine, photonLineOperations } from "./photon-lines.ts";
import { photonWakeId, verifyPhotonSpace } from "./photon-messages.ts";

type Connect = (url: string, options: ClientOptions) => WebSocket;
const sequence = z.number().int().nonnegative();
const session = z.object({ sid: z.string().min(1), pingInterval: z.number().int().positive(), pingTimeout: z.number().int().positive() });
const rejection = z.object({ fatal: z.boolean(), retryable: z.boolean(), retryAfterMs: sequence.optional() });
const acknowledgment = z.tuple([z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), projectId, apiVersion: z.literal(PHOTON_VERSION), startSeq: sequence }),
  z.object({ ok: z.literal(false), error: rejection }),
])]);
const delivery = z.tuple([z.literal("delivery"), z.unknown(), z.object({ seq: sequence, replyExpected: z.boolean() })]);

/** Engine.IO v4, Socket.IO default namespace, JSON text events only. Photon subscribes at project scope. */
export function photonEventWatcher(http: PhotonHttp, key: string, lines: ReturnType<typeof photonLineOperations>,
    connect: Connect = (url, options) => new WebSocket(url, options)) {
  const { project } = http;
  return function watch(line: PhotonLine, peer: string, space: string, onWake: () => void, signal: AbortSignal) {
    if (signal.aborted || !spaceId.safeParse(space).success || !peer || peer === line.number ||
        normalizeIMessageAddress(peer) !== peer || (line.kind === "shared" && line.peer !== peer)) return;
    const url = "wss://api.photon.codes/v1/projects/" + project + "/events/ws?EIO=4&transport=websocket";
    const notified = new Set<string>();
    let socket: WebSocket | undefined, reconnect: NodeJS.Timeout | undefined, deadline: NodeJS.Timeout | undefined;
    let stopped = false, cursor = 0, backoff = 1_000, minimumDelay = 0;
    function stop() {
      stopped = true;
      signal.removeEventListener("abort", stop);
      clearTimeout(deadline);
      clearTimeout(reconnect);
      socket?.terminate();
    }
    function retry() {
      if (stopped) return;
      const delay = Math.max(backoff, minimumDelay);
      minimumDelay = 0;
      backoff = Math.min(30_000, backoff * 2);
      reconnect = setTimeout(() => void open(), delay);
      reconnect.unref();
    }
    async function open() {
      try {
        if (stopped) return;
        const binding = await lines.current(line, signal);
        if (stopped) return;
        if (binding.optedAt === null) return stop();
        await verifyPhotonSpace(http, line, peer, space, signal);
        if (stopped) return;
        const ws = connect(url, { headers: { Authorization: "Bearer " + key }, handshakeTimeout: 10_000,
          maxPayload: 2 * 1024 * 1024, perMessageDeflate: false, followRedirects: false, rejectUnauthorized: true });
        socket = ws;
        let phase: "engine" | "namespace" | "subscribing" | "live" = "engine";
        let heartbeat = 45_000;
        function arm(ms: number) {
          clearTimeout(deadline);
          deadline = setTimeout(() => ws.terminate(), ms);
          deadline.unref();
        }
        function rejected(error: z.infer<typeof rejection>) {
          if (!error.fatal) return;
          if (!error.retryable || (error.retryAfterMs ?? 0) > 2_147_483_647) return stop();
          minimumDelay = error.retryAfterMs ?? 0;
          ws.terminate();
        }
        arm(12_000);
        ws.on("error", () => ws.terminate());
        ws.on("unexpected-response", (_request, response) => {
          response.destroy();
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 500 && status !== 429 && status !== 408) stop();
          else ws.terminate();
        });
        ws.once("close", () => { clearTimeout(deadline); socket = undefined; retry(); });
        ws.on("message", (data, binary) => {
          if (stopped || socket !== ws) return;
          try {
            if (binary || !Buffer.isBuffer(data)) return stop();
            const frame = data.toString("utf8");
            if (frame === "6") return;
            if (frame === "2" && phase !== "engine") {
              ws.send("3");
              if (phase === "live") arm(heartbeat);
              return;
            }
            if (phase === "engine" && frame.startsWith("0")) {
              const info = session.parse(JSON.parse(frame.slice(1)));
              heartbeat = Math.min(2_147_483_647, info.pingInterval + info.pingTimeout);
              phase = "namespace";
              ws.send("40");
              return;
            }
            if (phase === "namespace" && frame.startsWith("40{")) {
              z.object({ sid: z.string().min(1) }).parse(JSON.parse(frame.slice(2)));
              phase = "subscribing";
              // Event packet, subscription acknowledgement ID 0.
              ws.send("420" + JSON.stringify(["subscribe", { startSeq: cursor, apiVersion: PHOTON_VERSION }]));
              return;
            }
            if (phase === "subscribing" && frame.startsWith("430[")) {
              const [ack] = acknowledgment.parse(JSON.parse(frame.slice(3)));
              if (!ack.ok) return rejected(ack.error);
              if (ack.projectId !== project) return stop();
              if (cursor === 0) cursor = ack.startSeq;
              phase = "live";
              backoff = 1_000;
              arm(heartbeat);
              return;
            }
            if (frame === "1") return ws.terminate(); // Engine.IO transport closed.
            if (!frame.startsWith("42[")) return stop(); // Includes explicit namespace disconnect or auth rejection.
            const event: unknown = JSON.parse(frame.slice(2));
            if (!Array.isArray(event)) return stop();
            if (event[0] === "delivery_error") return rejected(rejection.parse(event[1]));
            if (phase !== "live" || event[0] !== "delivery") return;
            const [, envelope, { seq }] = delivery.parse(event);
            if (seq <= cursor) return;
            const eventId = photonWakeId(envelope, line, project, peer, space);
            if (eventId && !notified.has(eventId)) {
              onWake();
              if (notified.size >= 256) notified.delete(notified.values().next().value!);
              notified.add(eventId);
            }
            cursor = seq;
          } catch { stop(); }
        });
      } catch (error) {
        if (error instanceof PhotonError && (error.code === "photon_line_changed" ||
            (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429))) return stop();
        retry();
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    void open();
  };
}
