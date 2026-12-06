import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";

const prefix = "application/vnd.ollama.image.";
const modelDigest = "dde5aa3fc5ffc17176b5e8bdc82f587b24b2678c6c66101bf7da77af9f7ccdff";
const templateDigest = "966de95ca8a62200913e3f8bfbf84c8494536f1b94b49166851e76644e966396";
const paramsDigest = "56bb8bd477a519ffa694fc449c2413c6f0e1d3b1c88fa7e3c9d88d3ae49d4dcb";
type Layer = { mediaType?: unknown; digest?: unknown };

// This maps the stock Ollama Llama 3.2 template for the supported system/user
// exchange only. Other templates, adapters and parameters remain unsupported.
export const llama32Template = `{%- set system = messages[0].content if messages[0].role == 'system' else '' -%}
{{- '<|start_header_id|>system<|end_header_id|>\\n\\nCutting Knowledge Date: December 2023\\n\\n' + system + '\\n<|eot_id|>' -}}
{%- for message in messages -%}
{%- if message.role == 'user' -%}{{- '<|start_header_id|>user<|end_header_id|>\\n\\n' + message.content + '<|eot_id|><|start_header_id|>assistant<|end_header_id|>\\n\\n' -}}{%- endif -%}
{%- endfor -%}`;
export const llama32Stop = ["<|start_header_id|>", "<|end_header_id|>", "<|eot_id|>"];

export async function stockLlama32Profile(root: string, layers: Layer[]): Promise<boolean> {
  const expected = new Map([[`${prefix}model`, modelDigest], [`${prefix}template`, templateDigest], [`${prefix}params`, paramsDigest]]);
  const remaining = layers.filter(layer => layer?.mediaType !== `${prefix}license`);
  if (remaining.length !== expected.size || remaining.some(layer => typeof layer?.mediaType !== "string" || !expected.has(layer.mediaType) || layer.digest !== `sha256:${expected.get(layer.mediaType)}`) ||
    new Set(remaining.map(layer => layer.mediaType)).size !== expected.size) return false;
  for (const digest of expected.values()) {
    const path = join(root, "blobs", `sha256-${digest}`), info = await stat(path);
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0 || await realpath(path) !== path) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest("hex") !== digest) return false;
  }
  return true;
}
