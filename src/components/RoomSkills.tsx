import { useEffect, useRef, useState } from "react";
import { Forward, Share2, X } from "lucide-react";
import { offersSkillCommand } from "../../shared/skill-command";
import type { SkillsLibrarySkillWire as Skill } from "../../shared/wire";
import { leadComposerDraft } from "@/lib/drafts";
import { groupDisplayName } from "@/lib/group-name";
import { t } from "@/lib/i18n";
import { skillDescription } from "@/lib/library-skill-presentation";
import { activateLibrarySkill } from "@/lib/library-skill-use";
import { mentionPicksFor } from "@/lib/mention-picks";
import { focusFeedComposer, roomFeedShows } from "@/lib/room-feed";
import { feedDraftThread } from "./room-feed/start-thread";
import { useStoreRef } from "@/state/store-ref";
import { closeRoomPanel } from "@/lib/room-panel";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/api";
import type { Bot, Group } from "@/state/store";
import { sameItems, useStoreSelector } from "@/state/store-select";
import { WorkDestination } from "./WorkDestination";

type Link = Pick<Skill, "name" | "importedAt">;
const same = (a: Link, b: Link) => a.name === b.name && a.importedAt === b.importedAt;

function change(id: string, { name, importedAt }: Link, action: "share" | "remove" | "forward", from?: string) {
  return api(`/api/skills-library/rooms/${encodeURIComponent(id)}`, {
    method: "POST", body: JSON.stringify({ action, name, importedAt, from }),
  });
}

export function useCanManageSkills(enabled: boolean) {
  return useOwnerOrAdmin(enabled && typeof window !== "undefined" && !window.ogb?.remoteClient?.active);
}

export function ShareLibrarySkill({ skill, from, close }: { skill: Skill; from?: string; close: () => void }) {
  const groups = useStoreSelector(s => s.groups.filter(g => !g.dm && g.id !== from), sameItems);
  const action = from ? t("trace.action.forward") : t("chat.preview.share");
  return <WorkDestination title={`${action} · ${skill.name}`} close={close} choices={groups.map(g => {
    const shared = g.sharedSkills?.some(item => same(item, skill));
    return {
      key: g.id, title: groupDisplayName(g), disabled: shared,
      detail: shared ? t("place.view.autoTeam.short") : action,
      choose: async () => { await change(g.id, skill, from ? "forward" : "share", from); },
    };
  })} />;
}

function UseRoomSkill({ group, members, skill, close }: { group: Group; members: Bot[]; skill: Skill; close: () => void }) {
  const store = useStoreRef();
  const current = useRef({ group, skill });
  current.current = { group, skill };
  const active = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  return <WorkDestination title={`${t("personalInbox.saveSkill")} · ${skill.name}`} close={close}
    choices={members.map(bot => ({
      key: bot.id, title: bot.name,
      detail: skill.assignedBots.some(b => b.id === bot.id) ? t("personalInbox.saveSkill") : t("skills.library.assign"),
      choose: async () => {
        await activateLibrarySkill({ botId: bot.id, threadId: bot.threadId }, skill, { id: group.id, importedAt: skill.importedAt });
        if (!active.current || current.current.group.threadId !== group.threadId ||
          !current.current.group.memberIds.includes(bot.id) || !same(current.current.skill, skill)) throw new Error();
        const feed = roomFeedShows(store.state().config, group);
        const draft = `group:${group.id}:${feed ? feedDraftThread(group.id) : group.threadId}`;
        mentionPicksFor(draft).pick({ id: bot.id, name: bot.name, bot });
        leadComposerDraft(draft, `/${skill.name} @${bot.name} `);
        closeRoomPanel({ refocus: !feed });
        if (feed) requestAnimationFrame(() => focusFeedComposer(group.id));
      },
    }))} />;
}

export function RoomSkills({ group, members }: { group: Group; members: Bot[] }) {
  const [skills, setSkills] = useState<Skill[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<{ action: "forward" | "use"; link: Link }>();
  const others = useStoreSelector(s => s.groups.some(g => !g.dm && g.id !== group.id));
  useEffect(() => {
    let stale = false;
    setFailed(false);
    void api<{ skills: Skill[] }>("/api/skills-library").then(({ skills }) => {
      if (!stale) setSkills(skills.filter(s => s.enabled));
    }, () => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [retry]);
  async function update(item: Link, action: "share" | "remove") {
    setFailed(false);
    setBusy(true);
    try { await change(group.id, item, action); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const linked = group.sharedSkills ?? [];
  const available = (item: Link) => skills?.find(s => same(item, s));
  const selectedSkill = selected && linked.some(link => same(link, selected.link)) && available(selected.link);
  const matches = (item: Link) => [item.name, available(item)?.description].join(" ").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const shared = linked.filter(matches);
  const rest = skills?.filter(s => !linked.some(item => same(item, s)) && matches(s)) ?? [];
  const close = () => setSelected(undefined);
  return <>
    {failed && <div role="alert" className="text-[13px] text-danger">{t("skills.library.unavailable")} <button type="button"
      className="underline" onClick={() => setRetry(n => n + 1)}>{t("chat.retry")}</button></div>}
    {!failed && !skills && <p role="status">{t("skills.library.loading")}</p>}
    {skills && <>
      <input type="search" className="rounded-lg bg-inset px-3 py-2 text-[14px] text-ink"
        aria-label={t("skills.library.searchPlaceholder")} placeholder={t("skills.library.searchPlaceholder")}
        value={query} onChange={e => setQuery(e.target.value)} />
      {shared.map(link => {
        const skill = available(link);
        return <section key={link.name} className="rounded-xl border border-hairline p-3">
          <div className="flex items-center gap-1">
            <strong className="min-w-0 flex-1 truncate text-[14px] text-ink">{link.name}</strong>
            <button type="button" aria-label={t("rail.remove")} disabled={busy} className="ui-button ui-button-sm max-md:min-h-11 max-md:min-w-11"
              onClick={() => void update(link, "remove")}><X size={14} /></button>
          </div>
          <p className="my-2 line-clamp-3 text-[13px] text-ink-secondary">{skill ? skillDescription(skill) : t("skills.library.unavailable")}</p>
          {skill && <div className="flex flex-wrap gap-2">
            {members.length > 0 && !members.some(bot => bot.yourAccess === "view") && offersSkillCommand(skill.name) && <button type="button" className="ui-button ui-button-primary max-md:min-h-11"
              onClick={() => setSelected({ action: "use", link })}>{t("personalInbox.saveSkill")}</button>}
            {others && <button type="button" className="ui-button max-md:min-h-11" onClick={() => setSelected({ action: "forward", link })}>
              <Forward size={14} />{t("trace.action.forward")}</button>}
          </div>}
        </section>;
      })}
      {rest.length > 0 && <h3 className="text-[13px] font-semibold text-ink-secondary">{t("skills.library.title")}</h3>}
      {rest.map(s => <div className="flex items-center gap-2" key={s.name}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] text-ink">{s.name}</p>
          <p className="line-clamp-2 text-[12px] text-ink-secondary">{skillDescription(s)}</p>
        </div>
        <button type="button" className="ui-button max-md:min-h-11" disabled={busy} onClick={() => void update(s, "share")}>
          <Share2 size={14} />{t("chat.preview.share")}</button>
      </div>)}
      {!rest.length && !shared.length && <p className="text-[13px] text-ink-secondary">{t("chat.find.noResults")}</p>}
      {selectedSkill && selected?.action === "forward" && <ShareLibrarySkill skill={selectedSkill} from={group.id} close={close} />}
      {selectedSkill && selected?.action === "use" && <UseRoomSkill group={group} members={members} skill={selectedSkill} close={close} />}
    </>}
  </>;
}
