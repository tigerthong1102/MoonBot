// Ship the matching vocabulary alone via Android's default asset directory.
import { mkdir, writeFile } from "node:fs/promises";
import prompts from "../../shared/discovery/prompts.json" with { type: "json" };
import excluded from "../../shared/discovery/exclude.json" with { type: "json" };

const dir = new URL("../../android/app/src/main/assets/discovery/", import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(
  new URL("prompts.json", dir),
  "[\n" + prompts.map(({ id, terms }) => JSON.stringify({ id, terms })).join(",\n") + "\n]\n",
);
await writeFile(new URL("exclude.json", dir), JSON.stringify(excluded, null, 2) + "\n");

// Use the same publication headings on both native clients, including aliases
// returned by older Android versions and script-specific iOS locales.
const { default: labels } = await import("../../shared/browser-whats-new.json", { with: { type: "json" } });
const { default: registry } = await import("../../shared/localization/registry.json", { with: { type: "json" } });
const titles = {};
for (const { id, tag, aliases } of registry) {
  for (const code of [id, tag, ...aliases]) titles[code.toLowerCase()] = labels[id].title;
}
const json = JSON.stringify(titles, null, 2) + "\n";
await writeFile(new URL("titles.json", dir), json);
await writeFile(new URL("../../shared/discovery/titles.json", import.meta.url), json);
