// electron-builder renames LICENSE before afterExtract on Windows and Linux.
// On macOS both notices start outside the app dragged from the DMG.
import { copyFile, cp, mkdir } from "node:fs/promises";
import { join } from "node:path";

export default async function preserveElectronNotices({ appOutDir, electronPlatformName }) {
  const mac = electronPlatformName === "darwin";
  const resources = mac ? join("Electron.app", "Contents", "Resources") : "resources";
  const licenses = join(appOutDir, resources, "licenses");
  await mkdir(licenses, { recursive: true });
  for (const file of ["LICENSE", "LICENSES.chromium.html"]) {
    const source = !mac && file === "LICENSE" ? "LICENSE.electron.txt" : file;
    await copyFile(join(appOutDir, source), join(licenses, "Electron-" + file));
  }
  if (mac || electronPlatformName === "win32") {
    const cua = new URL("../third_party/cua-driver/", import.meta.url);
    await cp(new URL("sdk/", cua), join(licenses, "cua-sdk"), { recursive: true });
    if (mac) {
      await copyFile(new URL("macos-saved-steps.patch", cua), join(licenses, "cua-sdk", "macos-saved-steps.patch"));
    }
  }
}
