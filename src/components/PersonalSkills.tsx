import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { parseSkillMd } from "../../shared/skill-md";

type PersonalSkill = { seq: number; body: string };

function PersonalSkillRow({ skill, onImport }: { skill: PersonalSkill; onImport(text: string): Promise<string> }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const parsed = parseSkillMd(skill.body);
  const title = "name" in parsed ? parsed.name : skill.body.match(/^#\s+(.+)$/m)?.[1] || skill.body.trim().split("\n")[0];
  const share = window.ogb?.personalInbox?.sharePersonalSkill;
  async function shareSkill() {
    if (!share || busy) return;
    setBusy(true);
    setMessage("");
    try { await share(skill.seq); }
    catch { setMessage(t("personalInbox.unavailable")); }
    finally { setBusy(false); }
  }
  async function add() {
    setBusy(true);
    try {
      const name = await onImport(skill.body);
      setMessage(t("skills.library.imported", { name }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("skills.error.import"));
    } finally { setBusy(false); }
  }
  return (
    <details className="rounded-xl border border-hairline/40 p-3">
      <summary className="cursor-pointer wrap-anywhere text-[13px] font-medium text-ink" dir="auto">{title}</summary>
      <pre dir="auto" className="my-3 max-h-64 overflow-auto font-mono text-[12px] whitespace-pre-wrap wrap-anywhere">{skill.body}</pre>
      <div className="flex flex-wrap gap-2">
        {share && <button type="button" className="ui-button" disabled={busy} onClick={shareSkill}>{t("chat.preview.share")}</button>}
        {"name" in parsed && <button type="button" className="ui-button" disabled={busy} onClick={add}>{t("skills.library.importButton")}</button>}
      </div>
      {message && <div role="status" className="mt-2 text-[12px]">{message}</div>}
    </details>
  );
}

export function PersonalSkills({ query, onImport }: { query: string; onImport(text: string): Promise<string> }) {
  const [items, setItems] = useState<PersonalSkill[]>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const inbox = window.ogb?.personalInbox;
    if (!inbox?.personalSkills) return;
    const read = inbox.personalSkills;
    let request = 0;
    function load() {
      const version = ++request;
      setItems(undefined);
      setFailed(false);
      void read().then(rows => {
        if (request === version) setItems(rows);
      }, () => { if (request === version) setFailed(true); });
    }
    load();
    const account = window.ogb?.personalAccount?.onChange(load);
    const visibility = inbox.onVisibility?.(shown => {
      if (shown) { ++request; setItems(undefined); }
      else load();
    });
    return () => { ++request; account?.(); visibility?.(); };
  }, [revision]);
  if (failed) return (
    <div role="alert" className="flex items-center gap-2 text-[13px]">
      {t("skills.library.loadError")}
      <button type="button" className="ui-button" onClick={() => setRevision(r => r + 1)}>{t("chat.retry")}</button>
    </div>
  );
  if (!items) return <p role="status">{t("skills.library.loading")}</p>;
  const matches = items.filter(item => item.body.toLowerCase().includes(query.trim().toLowerCase()));
  if (!matches.length) return <p className="text-[13px] text-ink-secondary">{t(query.trim() ? "skills.library.noMatches" : "personalInbox.noSaved")}</p>;
  return <>{matches.map(skill => <PersonalSkillRow key={skill.seq} skill={skill} onImport={onImport} />)}</>;
}
