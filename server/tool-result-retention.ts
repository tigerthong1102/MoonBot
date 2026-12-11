// The gate and the hook share a folder, but only the gate's timestamped JSON files expire independently of chat history.
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hookOutputPath } from "./tool-result-spill.ts";

export const HOOK_OUTPUT = /^[0-9a-f]{64}\.txt$/;

/** One scan includes all persisted branches. Construct paths from the original thread ID: two IDs may share a
 * sanitized directory, while their hashes differ. If the database changes after the scan, retry on a later pass. */
export function retainedToolOutputs(root: string, databasePath: string) {
  const identity = lstatSync(databasePath);
  if (!identity.isFile()) throw new Error("Transcript database unavailable");
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const version = database.prepare("PRAGMA data_version");
    const initial = version.get()?.data_version;
    const paths = new Set<string>();
    for (const row of database.prepare(`
      SELECT thread_id, json_extract(json, '$.turnId') AS turn, json_extract(json, '$.tool.itemId') AS item
      FROM messages WHERE kind = 'activity' AND json_type(json, '$.tool.fullResult') IS NOT NULL
    `).iterate()) {
      if (typeof row.thread_id !== "string" || typeof row.turn !== "string" || typeof row.item !== "string") {
        throw new Error("Cannot identify a retained tool output");
      }
      const path = hookOutputPath(root, row.thread_id, row.turn, row.item);
      if (path) paths.add(path);
    }
    return {
      retains(path: string) {
        const current = lstatSync(databasePath);
        if (current.dev !== identity.dev || current.ino !== identity.ino || version.get()?.data_version !== initial) {
          throw new Error("Transcript database changed during sweep");
        }
        return paths.has(path);
      },
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
