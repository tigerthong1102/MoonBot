import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { formatTime } from "@/lib/clock-time";
import { StoreContext } from "@/state/store";
import { Segmented } from "@/components/bot-panel/rows";
import { ServerCommands } from "@/components/devices/ServerCommands";
import { PairCodePanel } from "@/components/devices/PairCodePanel";
import { DeviceDetails } from "@/components/devices/DeviceDetails";
import { DevicesNotice, HereSection } from "@/components/devices/DeviceRows";
import { ShareComputerPanel } from "@/components/devices/ShareComputer";

const root = createRoot(document.getElementById("root"));
const unexpected = () => { throw Error("Unexpected device fixture action"); };
const host = "laptop-test-537.office.example.invalid";
const origin = "https://" + host;
const sources = [{ type: "session", id: "inbound" }, { type: "place", id: "outbound" }];
const device = {
  id: "test", kind: "server", name: "Studio", address: origin, status: "offline", sources,
  routes: ["tailscale", "internet"], version: "1.2.3", access: "full", email: "qa+international@example.invalid",
  lastSeen: 1, actions: sources.map(source => ({ type: "remove", source })),
};
const here = { ...device, here: true, name: "Studio", status: "online", kind: "desktop", sources: [], actions: [], routes: [] };
const network = { state: "ready", shared: false, name: host };
const data = { state: { bots: [], config: {}, rooms: [], threads: [] }, dispatch: unexpected };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const expiresAt = Date.now() + 600000;
  window.fetch = async (input, init) => {
    const path = new URL(input, "https://app.example.invalid").pathname;
    if (init?.method === "DELETE" && path === "/api/auth/pairing/fixture") return Response.json({ ok: true });
    if (path === "/api/auth/session") return Response.json({ kind: "loopback" });
    if (path === "/api/config") return Response.json({ membership: { authority: "local", pairingCodes: true } });
    if (path === "/api/auth/sessions") return Response.json({ sessions: [], current: null });
    if (path === "/api/auth/pairing") return Response.json({ id: "fixture", expiresAt, code: "ABCD-EFGH-IJKL", url: null });
    if (path === "/api/share/addresses") return Response.json({ port: 8799, addresses: view === "emptyShare" ? [] : [{ origin, kind: "lan", open: true }], lanAllowed: true, lanOn: false, lanError: null });
    throw Error("Unexpected path " + path);
  };
  const share = ["guestShare", "ownerShare", "emptyShare"].includes(view);
  const panel = view === "typed" || view === "linked";
  const shared = view === "shared";
  const isHere = view === "phones" || shared;
  flushSync(() => root.render(
    <StoreContext.Provider value={data}>
      <div data-settings-look="simple">
        <div data-settings-page-open="devices" className="mx-auto max-w-xl p-4 text-ink [overflow-wrap:anywhere]">
          {panel ? <div data-add-panel="" className="flex flex-col gap-4">
            <Segmented wrap label={t("devicesPage.addFlow.computerModeLabel")} attr="data-add-computer-mode" value="share" onChange={unexpected}
              options={[{ value: "connect", label: t("devicesPage.addFlow.computerConnect") }, { value: "share", label: t("devicesPage.addFlow.computerShare") }]} />
            <PairCodePanel kind="computer" address={view === "typed" ? null : origin} onConnected={unexpected} />
          </div> : share ? <ShareComputerPanel network={view === "emptyShare" ? null : network} advanced={false} onBack={unexpected} onChanged={unexpected} onShareTailnet={unexpected} />
           : isHere ? <HereSection device={here} mark={null} opened={{ id: null, toggle: unexpected }} now={86400001} onAction={unexpected}
              network={{ network: { ...network, shared }, line: null, action: null, share: { on: shared, onPhonesOff: unexpected, onToggle: unexpected } }} />
           : view === "serverCommands" ? <div className="flex flex-col gap-3"><ServerCommands /></div>
           : view === "removed" ? <DevicesNotice text={t("devicesPage.removal.savedConnectionWithSignIn")} onDismiss={unexpected} />
           : <DeviceDetails device={device} onAction={unexpected} onRemoved={unexpected} now={86400001} pairing={false} onPairing={unexpected} />}
        </div>
      </div>
    </StoreContext.Provider>
  ));
  const find = selector => document.querySelector(selector);
  const target = panel ? "[data-pair-panel=computer]" : share ? "[data-share-create]:not(:disabled),[data-share-none]" :
    shared ? "[data-network-share=on]" : isHere ? "[data-network-phones-off]" : view === "serverCommands" ? "[data-server-command]" :
    view === "removed" ? "[data-devices-notice-close]" : "[data-device-sign-out]";
  for (let i = 0; i < 40 && !find(target); i++) await tick();
  if (!find(target)) throw Error("Missing " + view + " " + code + " " + document.body.innerText.slice(0, 120));
  if (view === "linked") flushSync(() => find("[data-pair-type-instead] button").click());
  if (view === "guestShare") flushSync(() => find("[data-share-audience=guest]").click());
  if (view === "emptyShare" && !find("[data-share-none]")) throw Error("Missing empty state");
  if (isHere) {
    const toggle = find("[data-network-share]");
    const track = toggle.getBoundingClientRect();
    const thumb = toggle.firstElementChild.getBoundingClientRect();
    const rtl = document.documentElement.dir === "rtl";
    if (toggle.getAttribute("aria-checked") !== String(shared)) throw Error("Wrong switch state " + code);
    if (Math.abs(thumb.top + thumb.height / 2 - track.top - track.height / 2) > 1 ||
        Math.abs(thumb.left + thumb.width / 2 - (track.left + track.width / 2 + (rtl !== shared ? 6 : -6))) > 1) throw Error("Incorrect switch layout " + code);
  }
  if (panel && (!find("[data-computer-code-access]")?.getClientRects().length || find("[data-pairing-code]")?.dir !== "ltr")) throw Error("Missing access scope or code direction");
  if (panel && find("[data-pairing-code]").nextElementSibling?.textContent !== t("pairing.worksOnceUntil", { time: formatTime(expiresAt) })) throw Error("Wrong localized expiry " + code);
  if (view === "linked" && find("[data-copy-link]")?.textContent !== t("remote.serverPairing.copyLink")) throw Error("Wrong copy label " + code);
  if (share && !find("[data-share-safety=" + (view === "guestShare" ? "guest" : "own") + "]")) throw Error("Missing share notice");
  if (/devices(Page)?[.][a-zA-Z]+[.]/.test(document.body.innerText)) throw Error("Untranslated device label");
  if (view === "serverCommands") {
    const install = find("[data-add-server-why] bdi[dir=ltr]");
    const flag = install?.querySelector("span");
    if (install?.textContent !== "pnpm install --frozen-lockfile" || flag?.textContent !== "--frozen-lockfile" || flag.getClientRects().length !== 1) throw Error("Split install option " + code);
    const commands = document.querySelectorAll("[data-server-command]");
    if (commands.length !== 2) throw Error("Missing server command");
    for (const [idx, flag] of ["--tunnel", "--tailscale"].entries()) {
      const option = commands[idx].querySelector("span");
      if (option?.textContent !== flag || option.getClientRects().length !== 1 || !commands[idx].textContent.endsWith(" " + flag)) throw Error("Split command option");
    }
  }
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
};
