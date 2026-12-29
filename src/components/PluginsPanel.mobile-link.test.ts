// @vitest-environment happy-dom
import {act, createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach, expect, it, vi} from "vitest";
import featured from "../../cloudflare/browser-app/featured-apps.json";
import {getDraft,setDraft} from "@/lib/drafts";
import {newChatThreadId} from "@/state/new-chat";

const fixture = vi.hoisted(() => ({
  state: {pluginsSurface:"apps", pluginsSearch:"#connect-googlesheets", bots:[{id:"ken",name:"Ken",modelSelection:{instanceId:"web"},composio:true}], instances:[], config:{profile:{email:"owner@example.test"}}},
  dispatch:vi.fn(),
  connected:false,
  configured:true,
  stale:false,
  pending:false,
  multiple:false,
  catalogFailed:false,
  accountStatus:"",
  readback:"active",
}));
vi.mock("@/state/store", () => ({
  api: vi.fn(async (path:string) => {
    if (path === "/api/connectors/catalog" && fixture.catalogFailed) throw Error("QA catalog unavailable");
    if (path === "/api/connectors/catalog") return {
      cards:[...featured, {slug:"not-selected",label:"Google Sheets",blurb:"catalog match"}],
      source:"api", configured:fixture.configured, mode:fixture.configured ? "self-hosted" : "unavailable"
    };
    if (path === "/api/connectors/googlesheets/authorize") return {url:"https://connect.composio.dev/fixture"};
    if (path === "/api/connectors/googlesheets/accounts/work") {
      if (fixture.readback === "unknown") throw Error("Lost response");
      return {ok:true};
    }
    if (path === "/api/connectors?services=googlesheets") {
      if (fixture.readback === "offline") throw Error("Offline");
      if (fixture.readback === "pending") return {services:{googlesheets:{
        connected:false, pending:true, accounts:[{id:"home",status:"PENDING"}]
      }}};
      const accounts = fixture.readback === "empty" ? [] :
        fixture.readback === "other" ? [{id:"home",status:"ACTIVE"}] :
          [{id:"work",status:"ACTIVE"}, ...(fixture.readback === "both" ? [{id:"home",status:"ACTIVE"}] : [])];
      return {services:{googlesheets:{connected:accounts.length > 0,accounts}}};
    }
    throw Error("Unexpected request");
  }),
  useStore: () => ({state:fixture.state, dispatch:fixture.dispatch})
}));
vi.mock("@/lib/connected-apps", () => ({
  preloadConnectedApps: vi.fn(async () => ({authoritative:!fixture.stale,services:{
    googlesheets:fixture.accountStatus ? {connected:false,pending:fixture.accountStatus==="PENDING",accounts:[{id:"ca_unlabelled",status:fixture.accountStatus}]} : fixture.connected ? {connected:true,pending:fixture.pending,accounts:[{id:"work",status:"ACTIVE"},...(fixture.multiple?[{id:"home",status:"ACTIVE"}]:[])]} : {connected:false,pending:fixture.pending},
    gmail:{connected:true,accounts:[{id:"other-app",status:"ACTIVE"}]}
  }})),
  connectorStatusMemory:vi.fn(()=>null),rememberConnectorStatus:()=>{},ownAppsPossible:()=>false
}));
vi.mock("@/lib/connector-oauth", async load => ({
  ...await load<object>(),
  reserveConnectionPage:()=>({open:async()=>false,cancel:()=>{}}),
}));
vi.mock("@/lib/github-sign-in",()=>({useGithubConnected:()=>null,useGithubShown:()=>false}));
vi.mock("@/lib/use-owner-or-admin",()=>({useOwnerOrAdmin:()=>true}));
vi.mock("@/lib/product-events",()=>({connectorConnect:vi.fn()}));
vi.mock("./McpServersPanel",()=>({McpServersPanel:()=>null}));

vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP","1");
const {api}=await import("@/state/store");
const {connectorStatusMemory,preloadConnectedApps}=await import("@/lib/connected-apps");
const {PluginsPanel}=await import("./PluginsPanel");

const draftId="bot:ken:"+newChatThreadId("ken");
afterEach(() => { fixture.readback="active"; setDraft(localStorage,draftId,""); vi.clearAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it.each(["signed-out","ready","active","pending","stale","multiple","disabled","occupied","linking","remote"])("selects only the requested app without granting access (%s)", async state => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("Offline")}));
  fixture.configured=state!=="signed-out";
  fixture.connected=["active","stale","multiple","disabled","occupied","linking","remote"].includes(state);
  fixture.pending=state==="pending" || state==="linking";
  fixture.multiple=state==="multiple";
  fixture.state.bots[0].composio=state!=="disabled";
  fixture.state.bots[0].id=state==="remote"?"cloud:ken":"ken";
  if(state==="occupied")setDraft(localStorage,draftId,"My existing draft");
  fixture.stale=state==="stale";
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  try {
    await act(async()=>root.render(createElement(PluginsPanel)));
    const tile=host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!;
    const available=fixture.configured && !fixture.stale;
    expect(host.querySelectorAll("[data-app-tile]")).toHaveLength(available ? 1 : 0);
    expect(host.querySelector("#plugins-title")?.textContent).toBe("Google Sheets");
    if (available) expect(tile.textContent).toContain("Google Sheets");
    expect(host.textContent).toContain(fixture.state.config.profile.email);
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector("[data-native-card]")).toBeNull();
    expect(document.activeElement).not.toBeInstanceOf(HTMLInputElement);
    expect(vi.mocked(api).mock.calls.map(c=>c[0])).toEqual(["/api/connectors/catalog"]);
    if(state==="signed-out")expect(host.querySelector("[data-web-connections]")?.textContent).toContain("Sign in with Composio");
    const chat=host.querySelector<HTMLButtonElement>("[data-linked-chat]");
    expect(!!chat).toBe(state==="active" || state==="occupied");
    if(state==="active" || state==="occupied"){
      expect(host.textContent).toContain("current web session only");
      expect(chat!.textContent).toBe("Ask Ken about Google Sheets");
      expect(tile.textContent).toContain("Account 1");
      expect(host.textContent).not.toContain("work");
      await act(async()=>chat!.click());
      expect(api).toHaveBeenCalledTimes(1);
      if(state==="occupied"){
        expect(fixture.dispatch).not.toHaveBeenCalled();
        expect(getDraft(localStorage,draftId)).toBe("My existing draft");
      }else{
        expect(fixture.dispatch.mock.calls.map(([action])=>action)).toEqual([{type:"togglePlugins",open:false},{type:"newTask",botId:"ken"}]);
        expect(getDraft(localStorage,draftId)).toBe("@Google Sheets ");
      }
    }
    if(state==="multiple"){
      await act(async()=>host.querySelector<HTMLButtonElement>("[data-web-connections] button[aria-expanded]")!.click());
      expect([...host.querySelectorAll("select option:not([disabled])")].map(o=>o.textContent)).toEqual(["Google Sheets · Account 2","Google Sheets · Account 1"]);
      const select=host.querySelector("select")!;
      expect(select.value).toBe("");
      expect(host.querySelector("textarea")).toBeNull();
      await act(async()=>{select.value="home"; select.dispatchEvent(new Event("change",{bubbles:true}));});
      expect(host.querySelector("textarea")!.value).toBe("");
      expect(api).toHaveBeenCalledTimes(1);
    }
    if(state==="pending"){
      await act(async()=>tile.querySelector("button")!.click());
      expect(api).toHaveBeenCalledTimes(1);
      expect(tile.querySelector("form")).toBeNull();
    }
    if(state==="stale"){
      expect(host.textContent).not.toContain("Account 1");
      expect(host.textContent).not.toContain("work");
      expect(host.querySelector('[role="alert"] button')?.textContent).toBe("Retry");
    }
    if(state==="ready"){
      await act(async()=>tile.querySelector("button")!.click());
      expect(api).toHaveBeenCalledTimes(1);
      const input=tile.querySelector("input")!;
      act(()=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"fixture");
        input.dispatchEvent(new Event("input",{bubbles:true}));
      });
      vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
      try{
        await act(async()=>tile.querySelector("form")!.requestSubmit());
        expect(api).toHaveBeenLastCalledWith("/api/connectors/googlesheets/authorize",{method:"POST",body:JSON.stringify({alias:"fixture"})});
        expect(tile.querySelector('[aria-label="Connected"]')).toBeNull();
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("blocked the connection page");
        expect(host.querySelector("[data-linked-chat]")).toBeNull();
        await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
        expect(host.querySelector("[data-linked-chat]")).toBeTruthy();
        expect(host.querySelector('[role="alert"]')).toBeNull();
      } finally {vi.useRealTimers();}
    }
  } finally { await act(async()=>root.unmount()); }
});

it("recovers a failed phone catalog read without linking an account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  fixture.configured = true;
  fixture.connected = fixture.pending = fixture.stale = false;
  fixture.catalogFailed = true;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retry?.textContent).toBe("Retry");
    expect(host.textContent).not.toContain("QA catalog unavailable");
    expect(host.querySelector("[data-app-tile]")).toBeNull();
    fixture.catalogFailed = false;
    await act(async () => retry!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-app-tile="googlesheets"]')).toBeTruthy();
    expect(vi.mocked(api).mock.calls.map(c => c[0])).toEqual(Array(2).fill("/api/connectors/catalog"));
  } finally {
    fixture.catalogFailed = false;
    await act(async () => root.unmount());
  }
});

it.each([["PENDING", "Đang chờ đăng nhập"], ["EXPIRED", "Đã hết hạn"], ["FAILED", "Thất bại"]])(
  "labels a linked account in Vietnamese without exposing the raw %s status", async (status, label) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
    const { loadLocale } = await import("@/lib/i18n");
    fixture.configured = true;
    fixture.stale = false;
    fixture.accountStatus = status;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await loadLocale("vi");
      await act(async () => root.render(createElement(PluginsPanel)));
      const tile = host.querySelector('[data-app-tile="googlesheets"]')!;
      expect(tile.textContent).toContain("Tài khoản 1 · " + label);
      expect(tile.innerHTML).not.toContain("ca_unlabelled");
      expect(tile.textContent).not.toContain(status.toLowerCase());
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
    } finally {
      fixture.accountStatus = "";
      await act(async () => root.unmount());
      await loadLocale("en");
    }
  },
);

it("distinguishes an unnamed account from an alias matching its generated label even after reordering", async () => {
  const { linkedAccountName } = await import("./AppTile");
  const accounts = [{ id: "ca_a", status: "ACTIVE" }, { id: "ca_b", status: "ACTIVE", alias: "Account 1" }];
  const reversed = [...accounts].reverse();
  expect(accounts.map(account => linkedAccountName(account, accounts))).toEqual(["Account 1", "Account 2 · Account 1"]);
  expect(reversed.map(account => linkedAccountName(account, reversed))).toEqual(["Account 2 · Account 1", "Account 1"]);
});

async function disconnectFirstAccount(tile: HTMLElement) {
  await act(async () => [...tile.querySelectorAll("button")].find(button => button.textContent === "Disconnect")!.click());
  const dialog = document.body.querySelector('[role="alertdialog"]')!;
  await act(async () => [...dialog.querySelectorAll("button")].find(button => button.textContent === "Disconnect")!.click());
}

async function beginAuthorization(tile: HTMLElement) {
  await act(async () => tile.querySelector("button")!.click());
  const input = tile.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "second");
    input.dispatchEvent(new Event("input", {bubbles:true}));
  });
  await act(async () => tile.querySelector("form")!.requestSubmit());
}

it.each(["button","link"])("resumes status checks when the phone authorization %s is used after polling times out", async control => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  fixture.configured = true;
  fixture.connected = control === "link";
  fixture.state.bots[0].id = "ken";
  fixture.state.bots[0].composio = true;
  fixture.pending = fixture.stale = fixture.multiple = false;
  fixture.readback = fixture.connected ? "active" : "empty";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.useFakeTimers({toFake:["setInterval","clearInterval","setTimeout","clearTimeout","Date"]});
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const tile = host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!;
    await beginAuthorization(tile);
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    const link = tile.querySelector("a")!;
    expect(link.href).toBe("https://connect.composio.dev/fixture");
    link.addEventListener("click", event => event.preventDefault());
    await act(async () => (control === "link" ? link : tile.querySelector("button")!).click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(tile.querySelector("button")?.textContent).toBe("Continue");
    fixture.readback = fixture.connected ? "both" : "active";
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(tile.querySelector("button")?.textContent).toBe("Add account");
    expect(tile.querySelector("a")).toBeNull();
    expect(!!host.querySelector("[data-linked-chat]")).toBe(!fixture.connected);
    expect(vi.mocked(api).mock.calls.filter(([url]) => url.endsWith("/authorize"))).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it.each(["empty", "active", "removing", "unknown", "offline"])("keeps the phone authorization link while the inventory is still %s", async before => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  fixture.configured = true;
  fixture.connected = before !== "empty";
  fixture.pending = fixture.stale = fixture.multiple = false;
  fixture.state.bots[0].id = "ken";
  fixture.state.bots[0].composio = true;
  fixture.readback = fixture.connected ? "active" : "empty";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.useFakeTimers({toFake:["setInterval","clearInterval","setTimeout","clearTimeout","Date"]});
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const tile = host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!;
    await beginAuthorization(tile);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(tile.querySelector("button")?.textContent).toBe("Continue");
    expect(tile.querySelector("a")?.href).toBe("https://connect.composio.dev/fixture");
    expect(host.querySelector("[data-linked-chat]")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("blocked the connection page");
    await act(async () => tile.querySelector("button")!.click());
    expect(vi.mocked(api).mock.calls.filter(([url]) => url.endsWith("/authorize"))).toHaveLength(1);
    if (["removing", "unknown", "offline"].includes(before)) {
      fixture.readback = before === "removing" ? "pending" : before;
      await disconnectFirstAccount(tile);
      expect(api).toHaveBeenCalledWith("/api/connectors/googlesheets/accounts/work", {method:"DELETE"});
      if (before !== "removing") {
        const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
        expect(retry.textContent).toBe("Retry");
        vi.mocked(preloadConnectedApps).mockResolvedValueOnce({authoritative:true, services:{
          googlesheets:{connected:false,pending:true,accounts:[{id:"home",status:"PENDING"}]}
        }});
        await act(async () => retry.click());
      }
      expect(host.querySelector("[data-app-tile] button")?.textContent).toBe("Continue");
      expect(host.querySelector<HTMLAnchorElement>("[data-app-tile] a")?.href).toBe("https://connect.composio.dev/fixture");
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
      fixture.readback = "other";
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(host.querySelector("[data-linked-chat]")).toBeTruthy();
      expect(host.querySelector("[data-app-tile] a")).toBeNull();
      expect(vi.mocked(api).mock.calls.filter(([url]) => url.includes("/accounts/"))).toHaveLength(1);
      expect(vi.mocked(api).mock.calls.filter(([url]) => url.endsWith("/authorize"))).toHaveLength(1);
    } else if (before === "active") {
      fixture.readback = "both";
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
      expect(tile.querySelector("button")?.textContent).toBe("Add account");
      expect(host.querySelector("[data-web-connections] button[aria-expanded]")).toBeTruthy();
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
      expect(tile.querySelector("button")?.textContent).toBe("Connect");
    }
    expect(host.querySelector("[data-app-tile] a")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("isolates ordinary web inventory reads from shared cache writes before and during removal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  const linked = fixture.state.pluginsSearch;
  fixture.state.pluginsSearch = "Google Sheets";
  fixture.configured = fixture.connected = true;
  fixture.multiple = fixture.pending = fixture.stale = false;
  fixture.readback = "empty";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const cached = {authoritative:true, services:{googlesheets:{connected:true,accounts:[{id:"work",status:"ACTIVE"}]}}};
    vi.mocked(connectorStatusMemory).mockReturnValue(cached);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const sharedWrite = vi.fn();
    vi.mocked(preloadConnectedApps).mockImplementationOnce(async (_force, _background, isolated) => {
      await gate;
      if (!isolated) sharedWrite(cached);
      return cached;
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh connection status"]')!.click());
    await disconnectFirstAccount(host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!);
    await act(async () => finish());
    expect(sharedWrite).not.toHaveBeenCalled();
    expect(preloadConnectedApps).toHaveBeenNthCalledWith(1, true, false, true);
    expect(host.querySelector('[data-app-tile="googlesheets"] button')?.textContent).toBe("Connect");
  } finally {
    fixture.state.pluginsSearch = linked;
    vi.mocked(connectorStatusMemory).mockReset();
    await act(async () => root.unmount());
  }
});

it("keeps removal retry visible when an older cached inventory refresh finishes last", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  fixture.configured = fixture.connected = true;
  fixture.multiple = fixture.pending = fixture.stale = false;
  fixture.readback = "unknown";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const cached = {authoritative:true, services:{googlesheets:{connected:true, accounts:[{id:"work",status:"ACTIVE"}]}}};
    vi.mocked(connectorStatusMemory).mockReturnValue(cached);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(preloadConnectedApps).mockImplementationOnce(async () => { await gate; return cached; });
    const refresh = host.querySelector<HTMLButtonElement>('button[aria-label="Refresh connection status"]')!;
    await act(async () => refresh.click());
    expect(refresh.disabled).toBe(true);
    await disconnectFirstAccount(host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!);
    expect(host.querySelector('[role="alert"] button')?.textContent).toBe("Retry");
    await act(async () => finish());
    expect(host.querySelector("[data-app-tile]")).toBeNull();
    expect(host.querySelector("[data-linked-chat]")).toBeNull();
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.textContent).toBe("Retry");
    expect(retry.disabled).toBe(false);
    fixture.connected = false;
    await act(async () => retry.click());
    expect(host.querySelector("[data-app-tile] button")?.textContent).toBe("Connect");
    expect(vi.mocked(api).mock.calls.filter(([url]) => url.includes("/accounts/"))).toHaveLength(1);
  } finally {
    vi.mocked(connectorStatusMemory).mockReset();
    await act(async () => root.unmount());
  }
});

it.each(["offline", "active", "unknown", "empty", "other"])("requires a confirmed account removal before offering phone actions (%s)", async readback => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  fixture.configured = fixture.connected = true;
  fixture.multiple = readback === "other";
  fixture.pending = fixture.stale = false;
  fixture.state.bots[0].id = "ken";
  fixture.state.bots[0].composio = true;
  fixture.readback = readback;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsPanel)));
    const tile = host.querySelector<HTMLElement>('[data-app-tile="googlesheets"]')!;
    await disconnectFirstAccount(tile);
    expect(vi.mocked(api).mock.calls.slice(1)).toEqual([
      ["/api/connectors/googlesheets/accounts/work",{method:"DELETE"}],
      ...(readback === "unknown" ? [] : [["/api/connectors?services=googlesheets"]]),
    ]);
    if (readback === "empty") {
      expect(host.querySelector("[data-app-tile] button")?.textContent).toBe("Connect");
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } else if (readback === "other") {
      expect(host.querySelector("[data-linked-chat]")).toBeTruthy();
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } else {
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
      expect(host.querySelector("[data-web-connections]")).toBeNull();
      expect(host.querySelector("[data-app-tile]")).toBeNull();
      const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
      expect(retry.textContent).toBe("Retry");
      fixture.connected = false;
      await act(async () => retry.click());
      expect(host.querySelector("[data-app-tile] button")?.textContent).toBe("Connect");
      expect(host.querySelector("[data-linked-chat]")).toBeNull();
      expect(vi.mocked(api).mock.calls.filter(([url]) => url.includes("/accounts/"))).toHaveLength(1);
    }
  } finally {
    await act(async () => root.unmount());
  }
});
