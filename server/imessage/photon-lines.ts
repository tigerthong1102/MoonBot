import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeIMessageAddress } from "../../shared/imessage.ts";
import { opaqueId, parsePhoton, PhotonError, projectId, rejectPhoton, resourceId, type PhotonHttp } from "./photon-http.ts";

export type PhotonLine = { kind: "dedicated" | "shared"; number: string; resourceId?: string; assignmentId?: string; peer?: string; revision?: string };
export type PhotonSettings = { mode: "dedicated" | "shared"; dedicatedLineAvailableNow: boolean; maxUserAssignments?: number };
export type PhotonOperation = {
  id: string; state: "pending" | "running" | "succeeded" | "failed" | "cancelled"; line?: PhotonLine; retryAfterMs?: number;
};

const instant = z.iso.datetime();
const number = z.string().regex(/^\+[1-9]\d{5,14}$/);
const resource = z.object({ id: resourceId, projectId, type: z.literal("cosmos_line"), state: z.string(), abilities: z.array(z.string()),
  updatedAt: instant, retiredAt: instant.nullish(), detail: z.object({ phoneNumber: number }) });
const assignment = z.object({ id: opaqueId, projectId, platform: z.literal("imessage"), handle: z.string(), assignedPhoneNumber: number,
  createdAt: instant, releasedAt: instant.nullish(), optIn: z.discriminatedUnion("state", [
    z.object({ state: z.literal("pending") }), z.object({ state: z.literal("received"), receivedAt: instant }),
  ]) });
const operation = z.object({ projectId, operationId: opaqueId, type: z.literal("resource.provision"), resourceType: z.literal("cosmos_line"),
  state: z.enum(["pending", "running", "succeeded", "failed", "cancelled"]), resourceId: resourceId.optional() });
const settingsSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("shared"), maxUserAssignments: z.number().int().nonnegative(), dedicatedLineAvailableNow: z.boolean() }),
  z.object({ mode: z.literal("dedicated"), dedicatedLineAvailableNow: z.boolean() }),
]);
const sharedPath = "/platforms/imessage/assignments", resPath = "/platforms/resources";

export function photonLineOperations(http: PhotonHttp) {
  function dedicatedLine(value: unknown, expected?: string): PhotonLine {
    const r = parsePhoton(resource, value);
    if (r.projectId !== http.project || (expected && r.id !== expected) || r.state !== "active" || r.retiredAt ||
        !r.abilities.includes("imessage")) return rejectPhoton("photon_line_changed");
    return { kind: "dedicated", resourceId: r.id, number: r.detail.phoneNumber, revision: r.updatedAt };
  }
  function sharedLine(value: unknown, expected?: string) {
    const a = parsePhoton(assignment, value);
    const peer = normalizeIMessageAddress(a.handle);
    if (!peer || a.projectId !== http.project || a.releasedAt || (expected && a.id !== expected)) return rejectPhoton("photon_line_changed");
    const line: PhotonLine = { kind: "shared", assignmentId: a.id, peer, number: a.assignedPhoneNumber, revision: a.createdAt };
    return { line, optedAt: a.optIn.state === "received" ? Math.max(Date.parse(a.createdAt), Date.parse(a.optIn.receivedAt)) : null };
  }
  async function current(line: PhotonLine, signal?: AbortSignal) {
    if (!line.revision) return rejectPhoton("photon_line_changed");
    if (line.kind === "dedicated") {
      const id = parsePhoton(resourceId, line.resourceId);
      const found = dedicatedLine((await http.request(resPath + "/" + id, { signal })).body, id);
      if (found.number !== line.number || found.revision !== line.revision) return rejectPhoton("photon_line_changed");
      return { line: found, optedAt: 0 };
    }
    const id = parsePhoton(opaqueId, line.assignmentId);
    const found = sharedLine((await http.request(sharedPath + "/" + id, { signal })).body, id);
    if (found.line.number !== line.number || found.line.peer !== line.peer || found.line.revision !== line.revision) return rejectPhoton("photon_line_changed");
    return found;
  }

  async function readOperation(value: unknown, wrapped: boolean, retryAfterMs?: number, expected?: string, signal?: AbortSignal): Promise<PhotonOperation> {
    const envelope = wrapped ? parsePhoton(z.object({ operation, resource: z.unknown().optional() }), value) : { operation: parsePhoton(operation, value), resource: undefined };
    const op = envelope.operation;
    if (op.projectId !== http.project || (expected && op.operationId !== expected)) return rejectPhoton();
    const result: PhotonOperation = { id: op.operationId, state: op.state, retryAfterMs };
    if (op.state === "succeeded") {
      if (!op.resourceId) return rejectPhoton();
      const currentResource = envelope.resource ?? (await http.request(resPath + "/" + op.resourceId, { signal })).body;
      result.line = dedicatedLine(currentResource, op.resourceId);
    }
    return result;
  }

  return {
    current,
    async settings(signal?: AbortSignal): Promise<PhotonSettings> {
      return parsePhoton(settingsSchema, (await http.request("/platforms/imessage", { signal })).body);
    },
    async provisionDedicated(key: string, signal?: AbortSignal) {
      if (!key) return rejectPhoton("photon_key_required");
      const result = await http.request("/platforms/imessage/dedicated", { key, body: {}, status: [202], signal });
      return readOperation(result.body, false, result.retryAfterMs, undefined, signal);
    },
    async getOperation(id: string, signal?: AbortSignal) {
      const result = await http.request("/platforms/operations/" + parsePhoton(opaqueId, id), { signal });
      return readOperation(result.body, true, result.retryAfterMs, id, signal);
    },
    async listLines(signal?: AbortSignal): Promise<PhotonLine[]> {
      const rows = await http.pages(resPath, { type: "cosmos_line", ability: "imessage", state: "active" }, "resources", resource, signal);
      const lines = rows.map(row => dedicatedLine(row));
      if (new Set(lines.map(line => line.resourceId)).size !== lines.length || new Set(lines.map(line => line.number)).size !== lines.length) return rejectPhoton();
      return lines;
    },
    async isAssigned(line: PhotonLine, signal?: AbortSignal): Promise<boolean> {
      try { await current(line, signal); return true; }
      catch (e) { if (e instanceof PhotonError && (e.status === 404 || e.status === 410 || e.code === "photon_line_changed")) return false; throw e; }
    },
    async assignShared(raw: string, signal?: AbortSignal): Promise<PhotonLine> {
      const peer = normalizeIMessageAddress(raw);
      if (!peer) return rejectPhoton("photon_handle_invalid");
      async function existing() {
        const rows = await http.pages(sharedPath, { includeReleased: "false" }, "assignments", assignment, signal);
        const matches = rows.filter(a => normalizeIMessageAddress(a.handle) === peer && !a.releasedAt);
        if (matches.length > 1) return rejectPhoton("photon_line_changed");
        if (matches[0]) return sharedLine(matches[0]).line;
      }
      let line = await existing();
      if (!line) {
        const key = "sb-invite-" + createHash("sha256").update(JSON.stringify([http.project, peer])).digest("hex");
        try { line = sharedLine((await http.request(sharedPath, { body: { handle: peer }, key, status: [201], signal })).body).line; }
        catch (error) {
          if (!(error instanceof PhotonError) || error.code !== "ASSIGNMENT_EXISTS") throw error;
          line = await existing();
        }
      }
      if (!line || line.peer !== peer) return rejectPhoton("photon_line_changed");
      return (await current(line, signal)).line;
    },
  };
}
