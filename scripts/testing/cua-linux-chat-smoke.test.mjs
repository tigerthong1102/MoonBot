import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { decodeLinuxDescriptor } from "../../server/local-computer.ts";
import { LINUX_CUA_RELEASE } from "../cua-linux-release.mjs";
import { linuxChatDescriptor } from "./cua-linux-chat-smoke.mjs";

it.each([false, true])("builds a supported Linux chat fixture for the staged driver (Wayland %s)", wayland => {
  const descriptor = linuxChatDescriptor({
    driver: process.execPath, pid: process.pid, socketPath: join(tmpdir(), "fixture.sock"), wayland,
  });
  expect(descriptor.driver.version).toBe(LINUX_CUA_RELEASE.version);
  const connection = decodeLinuxDescriptor(descriptor);
  expect(connection?.platform).toBe("linux");
  expect(connection.env.CUA_DRIVER_RS_ENABLE_WAYLAND).toBe(wayland ? "1" : undefined);
  descriptor.daemon.contractVersion = "0.8.0";
  expect(decodeLinuxDescriptor(descriptor)).toBeNull();
});
