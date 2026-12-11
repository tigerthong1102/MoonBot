import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

function supplyFilteredMedia(root) {
  const assets = join(root, "src/assets");
  const media = join(assets, "whats-new");
  mkdirSync(media);
  // Independently generated, solid grey 16 × 16 PNG and WebP fixtures.
  const logo =
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHElEQVQokWMoJxEwjGogAjAQowgZjGogBtA+lADLDmUQZuROwwAAAABJRU5ErkJggg==";
  const image = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoQABAAAUAmJaQAA3AA/t9WAAA=";
  writeFileSync(join(assets, "bubblav/logo.png"), Buffer.from(logo, "base64"), { flag: "wx" });
  const clip = join(media, "modelgo-light.mp4");
  execFileSync("ffmpeg", [
    "-nostdin",
    "-n",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=gray:s=16x16:d=0.04",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    clip,
  ]);
  for (const name of ["modelgo", "server", "team", "team-departments", "team-office-network", "team-own-apps"]) {
    for (const theme of ["light", "dark"]) {
      const base = join(media, name + "-" + theme);
      writeFileSync(base + ".webp", Buffer.from(image, "base64"), { flag: "wx" });
      if (["modelgo", "server", "team"].includes(name) && base + ".mp4" !== clip) copyFileSync(clip, base + ".mp4");
    }
  }
}

export function buildRenderers({ roots, report, destination, filteredVendor }) {
  const out = resolve(destination);
  mkdirSync(out);
  const manifest = {};
  for (const side of ["candidate", "reference"]) {
    if (report[side] === filteredVendor) supplyFilteredMedia(roots[side]);
    const dir = join(out, side);
    execFileSync(process.execPath, [resolve("node_modules/vite/bin/vite.js"), "build", "--outDir", dir], {
      cwd: roots[side],
      stdio: "inherit",
    });
    manifest[side] = {
      commit: report[side],
      htmlSha256: createHash("sha256").update(readFileSync(join(dir, "index.html"))).digest("hex"),
    };
  }
  writeFileSync(join(out, "builds.json"), JSON.stringify(manifest, null, 2) + "\n");
}
