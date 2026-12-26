import { expect, it, vi } from "vitest";

import type { RequestAuth } from "../request-auth.ts";
import { createConnectorRoutes, type ConnectorRouteDeps } from "./connectors.ts";
import { createSettingsApps, type SettingsAppsDeps } from "./settings-own-apps.ts";
import type { RouteContext } from "./table.ts";

const owner = { kind: "loopback", scopes: ["client", "admin"] } as const;
const admin = {
  kind: "session", via: "bearer", scopes: ["client", "admin"],
  session: { membershipAuthority: "team", email: "synthetic@example.invalid", teamRole: "admin", createdAt: 1 },
} as unknown as RequestAuth;

function setup() {
  const installation = { url: "https://fixture.invalid", token: "synthetic-person" };
  const composio = {
    removeAccount: vi.fn(async () => ({ removed: 1 })),
    removeService: vi.fn(async () => ({ removed: 2 })),
  };
  const host = {
    team: {}, ownAppsPossible: () => true, scopes: { scope: () => "person" },
    people: { appsAccess: vi.fn<() => typeof installation | null>(() => installation) },
    via: (access: typeof installation) => [{ name: "personal" }, access],
  };
  const settingsApps = createSettingsApps({ host, composio } as unknown as SettingsAppsDeps);
  const route = createConnectorRoutes({
    cfg: () => ({ name: "shared" }), composio, settingsApps,
    routineHoldsConnections: vi.fn(), connectionHealth: { removed: vi.fn() },
  } as unknown as ConnectorRouteDeps);
  async function call(auth: RequestAuth, suffix: string) {
    const json = vi.fn();
    await route({ method: "DELETE", auth, path: "/api/connectors/gmail" + suffix, json } as unknown as RouteContext);
    return json.mock.calls[0]?.slice(1);
  }
  return { composio, call, host, installation };
}

it("binds a paired owner's removal to one account, without falling back to a whole service", async () => {
  const { call, composio } = setup();
  expect(await call(owner, "/accounts/ca_work")).toEqual([200, { removed: 1 }]);
  expect(composio.removeAccount).toHaveBeenCalledWith({ name: "shared" }, "gmail", "ca_work");
  expect(composio.removeService).not.toHaveBeenCalled();
  expect(await call({ ...owner, trust: "service" }, "/accounts/ca_work")).toMatchObject([403, expect.anything()]);
  expect(composio.removeAccount).toHaveBeenCalledTimes(1);
  expect(await call(owner, "")).toEqual([200, { removed: 2 }]);
  expect(composio.removeService).toHaveBeenCalledWith({ name: "shared" }, "gmail");
});

it("retains the person's installation and exact account, including when their access disappears", async () => {
  const { call, composio, host, installation } = setup();
  expect(await call(admin, "/accounts/ca_work")).toEqual([200, { removed: 1 }]);
  expect(composio.removeAccount).toHaveBeenCalledWith({ name: "personal" }, "gmail", "ca_work", installation);
  expect(composio.removeService).not.toHaveBeenCalled();
  host.people.appsAccess.mockReturnValueOnce(null);
  expect(await call(admin, "/accounts/ca_work")).toEqual([200, { removed: 0 }]);
  expect(composio.removeAccount).toHaveBeenCalledTimes(1);
  expect(composio.removeService).not.toHaveBeenCalled();
  expect(await call(admin, "")).toEqual([200, { ok: true }]);
  expect(composio.removeService).toHaveBeenCalledWith({ name: "personal" }, "gmail", installation);
});
