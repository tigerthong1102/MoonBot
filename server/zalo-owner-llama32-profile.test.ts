import { expect, it } from "vitest";
import { stockLlama32Profile } from "./zalo-owner-llama32-profile.ts";

it("rejects altered or unrecognized model configurations without reading blobs", async () => {
  const prefix = "application/vnd.ollama.image.";
  const layers = [
    { mediaType: `${prefix}model`, digest: "sha256:dde5aa3fc5ffc17176b5e8bdc82f587b24b2678c6c66101bf7da77af9f7ccdff" },
    { mediaType: `${prefix}template`, digest: "sha256:966de95ca8a62200913e3f8bfbf84c8494536f1b94b49166851e76644e966396" },
    { mediaType: `${prefix}params`, digest: "sha256:56bb8bd477a519ffa694fc449c2413c6f0e1d3b1c88fa7e3c9d88d3ae49d4dcb" },
  ];
  expect(await stockLlama32Profile("/missing", [...layers, { mediaType: `${prefix}adapter`, digest: "sha256:undefined" }])).toBe(false);
  expect(await stockLlama32Profile("/missing", [layers[0], layers[1], { mediaType: `${prefix}unknown`, digest: "sha256:undefined" }])).toBe(false);
  expect(await stockLlama32Profile("/missing", [layers[0], layers[1], { ...layers[2], digest: "sha256:other" }])).toBe(false);
  expect(await stockLlama32Profile("/missing", [layers[0], layers[1], layers[1]])).toBe(false);
});
