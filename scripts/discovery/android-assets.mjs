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
