import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Android bundles generated copies using its existing default asset root.
// The shared JSON remains the single source; drift fails CI.
describe("Android model guidance bundled snapshot", () => {
  for (const name of ["models.json", "prices.json", "review.json"]) {
    it(`matches the canonical shared ${name} byte for byte`, () => {
      const canonical = readFileSync(new URL(`./model-guidance/${name}`, import.meta.url));
      const bundled = readFileSync(new URL(`../android/app/src/main/assets/model-guidance/${name}`, import.meta.url));
      expect(bundled.equals(canonical)).toBe(true);
    });
  }
});
