// Modified for StartupBot.
// Settings → Servers: what this app connects to. Each server saved by hand says how it is reached and how it is doing,
// with the one thing to do when it needs the person; My Cloud and teams are the Admin's. This app never stops a server:
// Remove only forgets it here and signs this app out.
import { startupbotRelease } from "../../shared/startupbot-release";
import { useEffect, useState } from "react";
import { Check, Copy, Laptop, Plus, X } from "lucide-react";
import { allowedServerOrigin, serverTransport } from "../../electron/server-address.mjs";
import type { ServerInstall, ServerStatus } from "../../electron/server-status.mjs";
import { useCopyFeedback } from "@/lib/copy-text";
import { byHand } from "@/lib/saved-servers";
import { t } from "@/lib/i18n";
import { formatTime } from "@/lib/clock-time";
import { OwnServerLink, RailSheet } from "./PlaceAddSheet";
import { SettingsLinkRow, SettingsRows } from "./SettingsPrimitives";
import { LendComputerSwitch } from "./LendComputerSwitch";
import { PlaceBadge } from "./settings/SettingsNav";
import { MakeHomeLine, useHomeOffers } from "./MakeHomeLine";

type Saved = Awaited<ReturnType<NonNullable<NonNullable<Window["ogb"]>["environments"]>["state"]>>;
type Entry = Saved["environments"][number];
type Sheet = { address: string; locked: boolean; title: string } | null;
/** A saved server of the person's own (this desktop is its admin), and how lending this computer to it is. */
export type OwnServerSharing = { id: string; enabled: boolean; connected: boolean; paused: boolean };

const TRANSPORT = { https: "servers.transport.https", tailscale: "servers.transport.tailscale", "private-http": "servers.transport.privateHttp", loopback: "servers.transport.loopback" } as const;

/** The update command that fits how the server was installed, pinned to this app's version. */
export function updateCommand(install: ServerInstall | null, version: string): string | null {
  if (install === "docker") return "git pull && ./update.sh";
  // The rootless Podman service's own update.sh, in the folder its installer uses unless told another.
  if (install === "podman-service") return "~/.local/share/openmausbot/update.sh";
  if (install === "source") return "git pull && pnpm install";
  const release = startupbotRelease(version);
  if (!release) return null;
  return install === "global" ? `npm install -g ${release.archiveUrl}` : `npx --package=${release.archiveUrl} startupbot serve`;
}

function UpdateNote({ name, status, appVersion, onHide }: { name: string; status: ServerStatus; appVersion: string; onHide: () => void }) {
  const command = updateCommand(status.install, appVersion);
  const { state, copy } = useCopyFeedback(command ?? "");
  return <div data-server-behind className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink">
    <span className="min-w-0 flex-[1_1_12rem]">{t("servers.behind", { name, server: status.version ?? "", app: appVersion })}</span>
    <div className="ms-auto flex min-w-0 max-w-full items-center gap-2">
      {command && <button type="button" onClick={copy} className="min-w-0 text-start font-medium text-accent-text hover:underline">{t(state === "copied" ? "servers.copied" : "servers.behind.copy")}</button>}
      <button type="button" onClick={onHide} aria-label={t("servers.behind.hide")} className="flex shrink-0 items-center justify-center text-ink-secondary hover:text-ink"><X size={13} /></button>
    </div>
  </div>;
}

function CopyAddress({ origin, name }: { origin: string; name: string }) {
  const { state, copy } = useCopyFeedback(origin);
  return <button type="button" onClick={copy} aria-label={t("servers.copyAddressFor", { name })} title={t(state === "copied" ? "servers.copied" : "servers.copyAddress")}
    className="rounded-md p-1.5 text-ink-secondary hover:bg-control hover:text-ink">{state === "copied" ? <Check size={14} /> : <Copy size={14} />}</button>;
}

/** One row's status line, with at most one button. */
function StatusLine({ status, onTryNow, onPairAgain, onEdit }: { status: ServerStatus | undefined; onTryNow: () => void; onPairAgain: () => void; onEdit: () => void }) {
  if (!status || status.state === "connected") return null;
  const action = (label: string, run: () => void) => <button type="button" onClick={run} className="max-w-full text-start max-sm:block sm:ms-2 sm:max-w-[calc(100%-0.5rem)] font-medium text-accent-text hover:underline">{label}</button>;
  const text = status.state === "checking" ? t("servers.state.checking")
    : status.state === "reconnecting" ? t("servers.state.reconnecting")
    : status.state === "cantReach" ? t("servers.state.cantReach", { time: formatTime(status.since) })
    : status.state === "signedOut" ? t("servers.state.signedOut") : t("servers.state.insecure");
  const blocked = status.state === "signedOut" || status.state === "insecure";
  return <div data-server-state={status.state} className={blocked || status.state === "cantReach" ? "text-[12px] text-danger" : "text-[12px] text-ink-secondary"}>
    <span className="max-sm:block max-sm:text-balance">{text}</span>
    {status.state === "cantReach" && action(t("servers.tryNow"), onTryNow)}
    {status.state === "signedOut" && action(t("servers.pairAgain"), onPairAgain)}
    {status.state === "insecure" && action(t("servers.editAddress"), onEdit)}
  </div>;
}

export function ServerList({ saved, busy, sharingOffered, ownServers = [], appVersion, onSwitch, onForget, onComputerAccess }: {
  saved: Saved; busy: boolean; sharingOffered: boolean; ownServers?: OwnServerSharing[]; appVersion: string | null;
  onSwitch: (id: string) => void; onForget: (id: string) => void; onComputerAccess: (id: string) => void;
}) {
  const bridge = window.ogb?.environments;
  const [statuses, setStatuses] = useState<ServerStatus[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [sheet, setSheet] = useState<Sheet>(null);
  const homeOffers = useHomeOffers();
  useEffect(() => {
    if (!bridge?.status) return;
    let current = true;
    const read = () => void bridge.status!().then((next) => { if (current) setStatuses(next); }).catch(() => {});
    read();
    const stop = bridge.onStatus?.(read);
    return () => { current = false; stop?.(); };
  }, [bridge, saved]);
  const statusOf = (id: string) => statuses.find((status) => status.id === id);
  const pairAgain = (entry: Entry) => setSheet({ address: entry.origin!, locked: true, title: t("servers.pairAgainTitle", { name: entry.name }) });
  const editAddress = (entry: Entry) => setSheet({ address: entry.origin!.replace(/^http:/, "https:"), locked: false, title: t("connect.otherTitle") });
  const rows: Entry[] = [{ id: "local", name: t("place.local"), kind: "local" }, ...saved.environments.filter((entry) => entry.kind !== "local")];
  return <>
    <SettingsRows icons>
      {rows.map((entry) => {
        const active = entry.id === saved.activeId;
        const status = byHand(entry) ? statusOf(entry.id) : undefined;
        const transport = byHand(entry) && status?.state !== "insecure" && allowedServerOrigin(entry.origin!)
          ? t(TRANSPORT[serverTransport(entry.origin!)]) : null;
        const where = entry.id === "local" ? t("servers.localHint")
          : entry.home ? t("servers.managed")
          : <><bdi dir="ltr">{new URL(entry.origin!).host}</bdi>{transport && <> · {transport}</>}</>;
        const share = ownServers.find((own) => own.id === entry.id);
        const showUpdate = status?.behind === true && appVersion !== null && !hidden.includes(`${entry.id}:${status.version}`);
        return <div key={entry.id} data-server-row={entry.id} className="flex min-w-0 flex-col px-4 py-3 [overflow-wrap:anywhere]">
          <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1">
            {/* A place shows the same mark as on the rail, in the nav and on Devices: its 24 px badge. */}
            {entry.id === "local"
              ? <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink/[0.05] text-ink-secondary"><Laptop size={18} aria-hidden="true" /></span>
              : <span className="flex size-8 shrink-0 items-center justify-center"><PlaceBadge place={{ kind: entry.home || entry.cloud ? "cloud" : "server", name: entry.name, color: entry.color ?? null, named: true }} size={24} /></span>}
            <div className="min-w-0 flex-[1_1_10rem]">
              <div className="text-[14px] leading-5 text-ink"><bdi>{entry.name}</bdi></div>
              <div data-server-where className="text-[13px] leading-[18px] text-ink-secondary">{where}</div>
              {status?.state === "connected" && status.version && <bdi dir="ltr" data-server-version className="text-xs text-ink-secondary">v{status.version}{status.install ? " · " + status.install : ""}</bdi>}
              <StatusLine status={status} onTryNow={() => void bridge?.retry?.(entry.id)} onPairAgain={() => pairAgain(entry)} onEdit={() => editAddress(entry)} />
            </div>
            <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
              {active ? <span className="shrink-0 text-[13px] leading-5 text-ink-secondary">{t("servers.current")}</span> :
                <button type="button" disabled={busy} aria-label={t("servers.switchTo", { name: entry.name })} onClick={() => onSwitch(entry.id)} className="ui-button shrink-0">{t("servers.switch")}</button>}
              {byHand(entry) && status?.state !== "signedOut" && <button type="button" disabled={busy} onClick={() => pairAgain(entry)} className="settings-quiet shrink-0 cursor-pointer">{t("servers.pairAgain")}</button>}
              {entry.id !== "local" && !entry.home && !entry.cloud && !share && sharingOffered && <button type="button" disabled={busy} aria-label={t("servers.computerAccessFor", { name: entry.name })} onClick={() => onComputerAccess(entry.id)} className="settings-quiet shrink-0 cursor-pointer">{t("servers.computerAccess")}</button>}
              {byHand(entry) && <CopyAddress origin={entry.origin!} name={entry.name} />}
              {entry.id !== "local" && !entry.home && <button type="button" disabled={busy} data-danger="" aria-label={t("servers.removeName", { name: entry.name })} title={t("servers.removeName", { name: entry.name })}
                onClick={() => onForget(entry.id)} className="settings-quiet shrink-0 cursor-pointer">{t("remote.devices.removeShort")}</button>}
            </div>
          </div>
          {/* "Let its bots use this computer": the same switch as its card, the add form and its Screen panel. */}
          {byHand(entry) && <LendComputerSwitch id={entry.id} className="mt-2 sm:ms-11" onChoose={() => onComputerAccess(entry.id)} />}
          {homeOffers.includes(entry.id) && <MakeHomeLine id={entry.id} name={entry.name} />}
          {showUpdate && <div className="sm:ps-11"><UpdateNote name={entry.name} status={status!} appVersion={appVersion!} onHide={() => setHidden((list) => [...list, `${entry.id}:${status!.version}`])} /></div>}
        </div>;
      })}
      <SettingsLinkRow title={t("connect.otherTitle")} leading={<span className="flex size-8 items-center justify-center rounded-full bg-ink/[0.05] text-ink-secondary"><Plus size={18} aria-hidden="true" /></span>}
        onClick={() => { if (!busy) setSheet({ address: "", locked: false, title: t("connect.otherTitle") }); }} data={{ "data-server-connect": "" }} />
    </SettingsRows>
    {sheet && <RailSheet focusKey={sheet.locked ? "pair-again" : "connect"} onClose={() => setSheet(null)}>
      <OwnServerLink onBack={null} onConnected={() => setSheet(null)} start={sheet} />
    </RailSheet>}
  </>;
}
