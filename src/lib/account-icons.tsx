import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isDefaultCeo } from "../../shared/default-bot";
import { isAnimalBody } from "../../shared/bot-body";
import { reserveAccountMascot } from "./new-bot-mascot";
import { discoveryRequest } from "./discovery";

type Icons = { owner: string; home: string; mascot: string; homeRevision: string; mascotRevision: string };
export function accountChief(bot: { chiefOfStaff?: boolean; defaultBot?: object; section?: string; title?: string; hidden?: boolean }) {
  return !bot.hidden && isDefaultCeo(bot);
}

type Choice = "home" | "mascot";
type Appearance = {
  icons: Icons | null;
  busy: boolean;
  resolving: boolean;
  failed: boolean;
  refresh(): void;
  choose(field: Choice, value: string): Promise<boolean>;
};

export function parseIcons(value: unknown): Icons | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Icons;
  if (typeof data.owner !== "string" || !data.owner ||
      typeof data.homeRevision !== "string" || typeof data.mascotRevision !== "string" ||
      typeof data.home !== "string" || (data.home && !/^(?:001|[A-Z]{2}):[a-z0-9-]{1,40}$/.test(data.home)) ||
      (data.mascot !== "" && !isAnimalBody(data.mascot))) return null;
  return data;
}

const Context = createContext<Appearance | null>(null);
export const useAccountIcons = () => useContext(Context);

export function AccountIconsProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const available = enabled && typeof window !== "undefined" && !window.ogb?.remoteClient?.active &&
    (!!window.ogb?.personalAccount?.discovery || import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1");
  const [resolving, setResolving] = useState(available);
  const [icons, setIcons] = useState<Icons | null>(null);
  const visibleMascot = icons?.mascot || (icons?.mascotRevision ? "animal-cat" : undefined);
  useEffect(() => reserveAccountMascot(available ? visibleMascot : undefined), [available, visibleMascot]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const generation = useRef(0);
  const current = generation.current;
  function reset() {
    generation.current++;
    request.current?.abort();
    request.current = null;
    saving.current = false;
    setResolving(available);
    setIcons(null);
    setBusy(false);
    setFailed(false);
  }
  async function refresh(keepFailure = false) {
    if (!available || request.current) return;
    const read = new AbortController();
    request.current = read;
    try {
      const result = await discoveryRequest({ action: "appearance.read" }, read.signal);
      if (read.signal.aborted) return;
      const next = parseIcons(result);
      if (!next && result !== null) throw Error("appearance");
      if (!keepFailure) setFailed(false);
      setIcons(previous => previous && next && previous.owner === next.owner &&
        previous.homeRevision === next.homeRevision && previous.mascotRevision === next.mascotRevision ? previous : next);
    } catch {
      if (!read.signal.aborted) setFailed(true);
    } finally {
      if (request.current === read) { request.current = null; setResolving(false); }
    }
  }
  useEffect(() => {
    if (!available) return;
    function refreshVisible() { if (!document.hidden) void refresh(); }
    function restart() { reset(); refreshVisible(); }
    const off = window.ogb?.personalAccount?.onChange?.(restart);
    const timer = window.setInterval(refreshVisible, 60000);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    refreshVisible();
    return () => {
      off?.();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("focus", refreshVisible);
      reset();
    };
  }, [available]);
  async function choose(field: Choice, value: string) {
    if (!icons || saving.current || current !== generation.current) return false;
    request.current?.abort();
    const write = new AbortController();
    request.current = write;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const next = parseIcons(await discoveryRequest({
        action: "appearance.save", owner: icons.owner, field, value,
        revision: field === "home" ? icons.homeRevision : icons.mascotRevision,
      }, write.signal));
      if (write.signal.aborted) return false;
      if (!next || next.owner !== icons.owner || next[field] !== value) throw Error("appearance");
      setIcons(next);
      return true;
    } catch {
      if (!write.signal.aborted) {
        setFailed(true);
        request.current = null;
        if (!document.hidden) void refresh(true);
      }
      return false;
    } finally {
      if (!write.signal.aborted) {
        saving.current = false;
        if (request.current === write) request.current = null;
        setBusy(false);
      }
    }
  }
  return <Context.Provider value={available ? { icons, busy, resolving, failed, refresh: () => void refresh(), choose } : null}>{children}</Context.Provider>;
}
