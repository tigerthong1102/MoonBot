import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import preserve from "./preserve-electron-notices.mjs";

it.each(["darwin", "linux", "win32"])("keeps both Electron notices inside the %s app", async platform => {
  const dir = await mkdtemp(join(tmpdir(), "electron-credits-"));
  try {
    const mac = platform === "darwin";
    const resources = mac ? join("Electron.app", "Contents", "Resources") : "resources";
    const output = join(dir, resources, "licenses");
    const copy = () => preserve({ appOutDir: dir, electronPlatformName: platform });
    await writeFile(join(dir, mac ? "LICENSE" : "LICENSE.electron.txt"), "Electron\r\n");
    await expect(copy()).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(join(dir, "LICENSES.chromium.html"), "<html>Chromium</html>");
    await copy();
    expect(await readFile(join(output, "Electron-LICENSE"), "utf8")).toBe("Electron\r\n");
    expect(await readFile(join(output, "Electron-LICENSES.chromium.html"), "utf8")).toBe("<html>Chromium</html>");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
