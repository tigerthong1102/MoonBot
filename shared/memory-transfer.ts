import { byteSize, checkSource, memoryScopes, type MemoryExcerpt, type MemoryScope } from "./account-memory.ts";

export const MEMORY_BUNDLE = "startupbot-memory-bundle-v1";
export const MEMORY_FILE = "startupbot-memory-v1";
export const MAX_BUNDLE_COUNT = 128;
export const MAX_EXPORT_TEXT = 1024 * 1024;
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

export function readMemoryFile(row: unknown, scope: MemoryScope): MemoryExcerpt {
  const source = row as MemoryExcerpt & {format: string};
  if (source?.format !== MEMORY_FILE || source.scope !== scope) throw Error("scope");
  const error = checkSource(source);
  if (error) throw Error(error);
  const {kind, name, text} = source;
  return {scope, kind, name, text};
}

export function readMemoryBundle(record: unknown, scope: MemoryScope): MemoryExcerpt[] {
  const bundle = record as {format: string; scope: string; sources: unknown[]};
  if (bundle?.format !== MEMORY_BUNDLE || bundle.scope !== scope || !memoryScopes.includes(scope)) throw Error("scope");
  if (!Array.isArray(bundle.sources) || !bundle.sources.length || bundle.sources.length > MAX_BUNDLE_COUNT) throw Error("size");
  const sources = bundle.sources.map(row => readMemoryFile(row, scope));
  if (sources.reduce((total, row) => total + byteSize(row.text), 0) > MAX_BUNDLE_BYTES) throw Error("size");
  return sources;
}

export function encodeMemoryBundle(scope: MemoryScope, sources: readonly MemoryExcerpt[]) {
  const record = {format: MEMORY_BUNDLE, scope, sources: sources.map(({scope, kind, name, text}) =>
    ({format: MEMORY_FILE, scope, kind, name, text}))};
  readMemoryBundle(record, scope);
  const data = JSON.stringify(record);
  if (byteSize(data) > MAX_BUNDLE_BYTES) throw Error("size");
  return data;
}
