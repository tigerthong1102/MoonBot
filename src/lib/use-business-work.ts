import { companySuffixes } from "../../apps/ai-pilot/opc-copy.js";
import { useEffect, useState } from "react";

type Bridge = NonNullable<NonNullable<Window["ogb"]>["businessWork"]>;
type Snapshot = NonNullable<Awaited<ReturnType<Bridge["list"]>>>;

interface BusinessWork {
  bridge: Bridge;
  revision: number;
  scopeRevision: number;
  companies: Map<string, string>;
  paused: Set<string>;
  links: Map<string, Set<string>>;
  busy: boolean;
  failed: boolean;
  toggle(target: string, companyId: string | null): Promise<void>;
}

function companyLabels(companies: Snapshot["companies"]) {
  const suffixes = companySuffixes(companies);
  return new Map(companies.map(({ id, name }) => {
    const suffix = suffixes.get(id);
    return [id, suffix ? `${name} · ${suffix}` : name] as const;
  }));
}

export function useBusinessWork(bridge = typeof window === "undefined" || window.ogb?.remoteClient?.active ? undefined : window.ogb?.businessWork) {
  const [view, setView] = useState<BusinessWork | null>(null);
  const [locked, setLocked] = useState<Bridge>();
  useEffect(() => {
    if (!bridge) {
      setView(null);
      setLocked(undefined);
      return;
    }
    let generation = 0;
    const refresh = async (failed = false): Promise<void> => {
      const ticket = ++generation;
      setView(null);
      const snapshot = await bridge.list().catch(() => null);
      if (ticket !== generation) return;
      setLocked(snapshot === null ? bridge : undefined);
      if (!snapshot?.companies.length) return;
      const companies = companyLabels(snapshot.companies);
      const paused = new Set(snapshot.companies.filter(row => row.paused).map(row => row.id));
      const links = new Map<string, Set<string>>();
      for (const { target, companyId } of snapshot.links) {
        if (!companies.has(companyId)) continue;
        const ids = links.get(target) ?? new Set<string>();
        ids.add(companyId);
        links.set(target, ids);
      }
      const { revision } = snapshot;
      let busy = false;
      const toggle = async (target: string, id: string | null) => {
        if (ticket !== generation || busy) return;
        const next = new Set(links.get(target));
        if (id === null) {
          if (!next.size) return;
          next.clear();
        } else if (!next.delete(id)) {
          if (!companies.has(id) || paused.has(id)) return;
          next.add(id);
        }
        busy = true;
        setView(current => current && { ...current, busy: true, failed: false });
        const ids = [...next];
        const saved = await bridge.assign(target, ids.length > 1 ? ids : ids[0] ?? null, revision).catch(() => false);
        if (ticket === generation) await refresh(!saved);
      };
      setView({ bridge, revision, scopeRevision: snapshot.scopeRevision, companies, paused, links, busy, failed, toggle });
    };
    const stop = bridge.onChanged(() => void refresh());
    void refresh();
    return () => {
      generation++;
      stop();
    };
  }, [bridge]);
  return { business: view?.bridge === bridge ? view : null, locked: !!bridge && locked === bridge };
}
