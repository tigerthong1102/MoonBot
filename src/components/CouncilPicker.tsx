import { t } from "@/lib/i18n";

const prefix = /^\/council(?:\s+--(critique|board)(?=\s|$))?(?=\s|$)\s*/i;

export function CouncilPicker({ text, edit, board }: { text: string; edit(value: string): void; board: boolean }) {
  const match = prefix.exec(text);
  const mode = match?.[1]?.toLowerCase();
  const select = (command: string) => edit(command + text.replace(prefix, ""));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-secondary">
      <label><input type="checkbox" checked={!!match}
        onChange={event => select(event.target.checked ? "/council " : "")} /> {t("room.council")}</label>
      {match && <label><input type="checkbox" checked={mode === "critique" || mode === "board"} disabled={mode === "board"}
        onChange={event => select(event.target.checked ? "/council --critique " : "/council ")} /> {t("room.councilCritique")}</label>}
      {match && board && <label><input type="checkbox" checked={mode === "board"}
        onChange={event => select(event.target.checked ? "/council --board " : "/council ")} /> {t("room.kenBoard")}</label>}
    </div>
  );
}
