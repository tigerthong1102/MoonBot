// Modified for StartupBot.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BODY_DEFS } from "./builders.ts";
import { maskFromPolylines } from "./raster.ts";
import { applyFit, boundsOf, fitTransform, flatten } from "./geometry.ts";
import { fieldFromMask } from "./sdf.ts";
import { buildClouds, report } from "./solve.ts";
import { MASCOT_BODIES, MASCOT_BODY_IDS } from "../../shared/mascot-bodies.ts";

// fileURLToPath, not `.pathname`: on Windows the latter yields "/C:/…" with a
// leading slash, which is not a usable cwd — spawnSync then fails ENOENT.
const root = fileURLToPath(new URL("../../", import.meta.url));

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("generated catalogs", () => {
  it("reproduces the desktop, iOS and Android catalogs from the same outlines", () => {
    const temp = mkdtempSync(join(tmpdir(), "startupbot-bodies-"));
    const files = [
      ["--typescript", "../../packages/phone-protocol/src/mascot-bodies.ts", "bodies.ts"],
      ["--swift", "../../ios/Sources/CompanionCore/MausBodies.swift", "bodies.swift"],
      ["--kotlin", "../../android/app/src/main/kotlin/com/openmausbot/companion/ui/MausBodies.kt", "bodies.kt"],
    ];
    try {
      const args = files.flatMap(([flag, , file]) => [flag, join(temp, file)]);
      execFileSync(process.execPath, ["--experimental-strip-types", "scripts/gen-mascot-bodies.ts", ...args], { cwd: root });
      for (const [, path, file] of files) {
        expect(readFileSync(join(temp, file), "utf8"), path).toBe(read(path));
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("every baked anchor", () => {
  /** The four extreme pointer aims the generator solves against. */
  const AIMS = [
    { x: -1, y: -1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: 1, y: 1 },
  ];

  it("clears the silhouette across every expression and every gaze", () => {
    for (const id of MASCOT_BODY_IDS) {
      const def = BODY_DEFS.find(s => s.id === id);
      const polylines = flatten(def.d);
      const fit = fitTransform(boundsOf(polylines));
      const sdf = fieldFromMask(maskFromPolylines(applyFit(polylines, fit), 256), 256);

      for (const aim of AIMS) {
        const result = report(buildClouds(0, undefined, aim), sdf, MASCOT_BODIES[id].anchor);
        expect(result.clipping, `${id} clips looking (${aim.x}, ${aim.y})`).toEqual([]);
      }
    }
  }, 120_000);
});

// Both native engines use flat arrays so individual animation frames allocate no points.
// Compare the actual native tables to the desktop geometry, including point order for morphs.
describe("native expression tables", () => {
  it.each([
    ["Swift", "../../ios/App/MausFaceData.swift"],
    ["Kotlin", "../../android/app/src/main/kotlin/com/openmausbot/companion/ui/MausFaceData.kt"],
  ])("keeps every %s expression aligned with StartupBot's display face", async (_, path) => {
    const { EXPRESSIONS, GAZE, MOUTHS } = await import("../../packages/phone-protocol/src/cursor-face-data.ts");
    const source = read(path);
    for (const [name, values] of [["expressionsFlat", EXPRESSIONS.flat(3)], ["gazeFlat", GAZE.flat()], ["mouthsFlat", MOUTHS.flat()]]) {
      const header = source.indexOf(name + ":");
      expect(header, name).toBeGreaterThan(0);
      const rows = source.slice(source.indexOf("\n", header) + 1).split(/\n    [)\]]/)[0];
      const numbers = rows.match(/-?\d+(?:\.\d+)?/g).map(Number);
      expect(numbers, name).toEqual(values.map(n => Number(n.toFixed(5))));
    }
  });
});
