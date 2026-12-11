// electron-builder removes these archive-root files when it renames Electron.app.
// Keep the notices with the application, including when dragged out of its DMG.
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export default async function preserveElectronNotices({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== "darwin") return;
  const licenses = join(appOutDir, "Electron.app", "Contents", "Resources", "licenses");
  await mkdir(licenses, { recursive: true });
  for (const file of ["LICENSE", "LICENSES.chromium.html"]) {
    await copyFile(join(appOutDir, file), join(licenses, "Electron-" + file));
  }
}
