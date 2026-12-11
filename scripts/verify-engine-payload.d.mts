import type { Plugin } from "vite";

export const engineRendererGuard: Plugin;
export function verifyEngineModule(id: string): void;
export function verifyEngineEntry(file: string, readManifest: () => string, isDirectory?: boolean): void;
export function verifyEnginePayload(root: string): void;
