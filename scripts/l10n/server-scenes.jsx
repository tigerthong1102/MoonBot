import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { StoreContext } from "@/state/store";
import { AddFormLendSwitch } from "@/components/LendComputerSwitch";
import { ServerList } from "@/components/ServerList";
import { MakeHomeConfirm } from "@/components/MakeHomeLine";

const root = createRoot(document.getElementById("root"));
const unexpected = () => { throw Error("Unexpected server action"); };
const data = { state: { config: {}, bots: [], rooms: [], threads: [] }, dispatch: unexpected };
const name = "Studio-West-2026";
const id = "example";
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function checkSwitch(toggle, checked, offset) {
  if (!toggle || toggle.getAttribute("aria-checked") !== String(checked)) throw Error("Incorrect sharing state");
  await Promise.all(toggle.getAnimations({ subtree: true }).map(motion => motion.finished));
  const track = toggle.getBoundingClientRect();
  const thumb = toggle.firstElementChild.getBoundingClientRect();
  const rtl = document.documentElement.dir === "rtl";
  const delta = thumb.left + thumb.width / 2 - track.left - track.width / 2;
  if (Math.abs(delta - (rtl !== checked ? offset : -offset)) > 1 ||
      Math.abs(thumb.top + thumb.height / 2 - track.top - track.height / 2) > 1) throw Error("Misaligned sharing switch " + JSON.stringify({ checked, delta, track, thumb, rtl, offset }));
}

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  if (view === "lendOff" || view === "lendOn") {
    const wishes = [];
    window.ogb = { lendComputer: { wish: async (_, value) => { wishes.push(value); } } };
    flushSync(() => root.render(<div className="mx-auto max-w-xl p-4 text-ink"><AddFormLendSwitch address="https://studio.example.invalid" /></div>));
    const toggle = document.querySelector("[data-lend-add] [role=switch]");
    await checkSwitch(toggle, false, 9);
    if (view === "lendOn") {
      flushSync(() => toggle.click());
      await checkSwitch(toggle, true, 9);
    }
    if (String(wishes) !== (view === "lendOn" ? "false,true" : "false")) throw Error("Unexpected initial sharing choice");
    await document.fonts.ready;
    return;
  }
  const move = view === "move";
  const behind = view === "update";
  const state = ["signedOut", "cantReach", "insecure"].includes(view) ? view : "connected";
  const origin = state === "insecure" ? "http://203.0.113.7:8799" : state === "cantReach" ? "http://192.168.1.26:8799" : "https://studio-long-host-name.example.invalid";
  const saved = { activeId: "local", environments: [{ id, name, origin, kind: "remote" }] };
  const on = view === "permissions" || view === "paused";
  window.ogb = {
    environments: { status: async () => [{ id, state, since: 1, behind, version: "1.0.0", install: "docker" }], retry: unexpected },
    workspaces: { homeOffers: async () => behind ? [id] : [] },
    lendComputer: {
      state: async () => ({ name, lendable: true, on, connected: true, paused: view === "paused", screen: view === "permissions" ? "permissions" : "ready" }),
      set: unexpected, allowScreen: unexpected,
    },
  };
  flushSync(() => root.render(<StoreContext.Provider value={data}>
    {move ? <MakeHomeConfirm id={id} name={name} open onCancel={unexpected} onStarted={unexpected} /> :
      <div data-settings-look="simple"><div data-settings-page-open="app" className="mx-auto max-w-xl p-4 text-ink">
        <ServerList saved={saved} busy={false} sharingOffered appVersion="1.0.1" onSwitch={unexpected} onForget={unexpected} onComputerAccess={unexpected} />
      </div></div>}
  </StoreContext.Provider>));
  const find = selector => document.querySelector(selector);
  const ready = move ? () => find("#confirm-dialog-body") : () => find("[data-lend-line]") &&
    (behind ? find("[data-server-behind]") && find("[data-make-home-start]") :
      state === "connected" ? find("[data-server-version]") : find("[data-server-state=" + state + "]"));
  for (let i = 0; i < 40 && !ready(); i++) await tick();
  if (!ready()) throw Error("Missing saved server " + view + " " + code);
  if (!move) {
    const row = find("[data-server-row=example]");
    if (!row.textContent.includes(new URL(origin).host)) throw Error("Missing host " + code);
    const where = row.querySelector("[data-server-where]").textContent;
    if (state === "insecure" && where !== new URL(origin).host) throw Error("Public HTTP mislabeled " + code);
    if (state === "cantReach" && !where.includes(t("servers.transport.privateHttp"))) throw Error("Missing private transport " + code);
    if (behind && row.querySelector("[data-make-home-start] svg").getBoundingClientRect().width < 12) throw Error("Collapsed move icon " + code);
    await checkSwitch(row.querySelector("[role=switch]"), on, 6);
    if (view === "permissions" && !find("[data-lend-allow]")) throw Error("Missing permission action " + code);
  } else {
    const body = find("#confirm-dialog-body");
    for (const key of ["rail.makeHomeSub", "servers.makeHomeSharing", "rail.makeHomeDataStays", "servers.makeHomeAfter"]) {
      if (!body.textContent.includes(t(key, { name }))) throw Error("Missing move detail " + key + " " + code);
    }
    const dialog = find("[role=alertdialog]");
    if (dialog.scrollHeight > dialog.clientHeight) {
      if (dialog.scrollTop > 0 || document.activeElement !== dialog) throw Error("Move instructions skipped " + code);
      const back = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true, bubbles: true });
      dialog.dispatchEvent(back);
      if (!back.defaultPrevented || document.activeElement !== dialog.querySelector("button:last-child")) throw Error("Lost reverse tab " + code);
      const next = new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true });
      document.activeElement.dispatchEvent(next);
      if (!next.defaultPrevented || document.activeElement !== dialog.querySelector("button")) throw Error("Lost cancel " + code);
      dialog.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    } else if (document.activeElement !== dialog.querySelector("button")) throw Error("Missing cancel focus " + code);
  }
  await document.fonts.ready;
};
