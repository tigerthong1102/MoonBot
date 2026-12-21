// Build avatar resources separately from launcher icons. Never substitute the app tile for a helper.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = fileURLToPath(new URL("../", import.meta.url));
const master = readFileSync(path.join(root, "branding/startupbot-mascot.png"));
const width = master.readUInt32BE(16);
if (width !== master.readUInt32BE(20) || master[25] !== 6) throw new Error("Expected a square RGBA mascot");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${width}"><image width="${width}" height="${width}" xlink:href="data:image/png;base64,${master.toString("base64")}"/></svg>`;
function render(px) {
  const image = new Resvg(svg, { fitTo: { mode: "width", value: px } }).render();
  if (image.width !== px || image.height !== px || image.pixels[3] || !image.pixels[2 * px * (px + 1) + 3])
    throw new Error("Incomplete or opaque mascot artwork");
  return image.asPng();
}
function save(file, data) {
  const dest = path.join(root, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, data);
}
for (const px of [40, 56, 88, 128, 192, 256]) {
  const bytes = render(px);
  save(`src/assets/startupbot/cursor-${px}.png`, bytes);
  if (px === 192) save("public/startupbot-mascot-192.png", bytes);
}
const native = render(512);
save("android/app/src/main/res/drawable-nodpi/startupbot_mascot.png", native);
const group = "ios/Shared/Assets.xcassets/StartupBotMascot.imageset/";
save(group + "startupbot-mascot.png", native);
save(group + "Contents.json", JSON.stringify({
  images: [{ filename: "startupbot-mascot.png", idiom: "universal" }],
  info: { author: "xcode", version: 1 },
}, null, 2) + "\n");
