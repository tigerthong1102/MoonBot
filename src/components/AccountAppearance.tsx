import { t, intlLocale } from "@/lib/i18n";
import { useAccountIcons } from "@/lib/account-icons";
import homes from "../../ios/App/RegionalHomeCatalog.json";
import { Select } from "./Select";
import { AnimalGallery } from "./AnimalGallery";

export function AccountAppearance() {
  const sync = useAccountIcons();
  if (!sync) return null;
  const { icons, failed, busy, choose, refresh } = sync;
  const design = homes.designs.find(item => item.region + ":" + item.variant === icons?.home);
  const locale = intlLocale();
  const names = new Intl.DisplayNames([locale], {type:"region"});
  const featured = new Intl.Locale(locale).language === "en" ? homes.featuredByLanguage.en : [];
  const options = [...featured.flatMap(code => homes.designs.filter(item => item.region === code)),
    ...homes.designs.filter(item => !featured.includes(item.region))];
  return <details className="my-2 min-w-0 rounded-xl border border-hairline/50 p-3 text-start text-sm"
    onToggle={event => { if (event.currentTarget.open) refresh(); }}>
    <summary className="cursor-pointer">{t("settings.section.appearance")} · {t("computer.android.home")} / Ken</summary>
    {failed && <p role="alert" className="mt-2 text-danger">{t("settings.account.connectionFailed")}
      <button type="button" className="ui-button" onClick={refresh}>{t("common.tryAgain")}</button></p>}
    {icons && <>
      <div className="my-3 flex min-w-0 items-center gap-2">
        {design && <House design={design}/>}
        {t("computer.android.home")}
        <Select className="min-w-0 flex-1" aria-label={t("computer.android.home")} value={icons.home} disabled={busy}
          onChange={event => void choose("home", event.target.value)}>
          <option value="">{t("model.effort.default")}</option>
          {options.map(({region,variant,name}) => <option key={region+":"+variant} value={region+":"+variant}>
            {region === "001" ? name : names.of(region) + " · " + name}
          </option>)}
        </Select>
      </div>
      {featured.length > 0 && <div className="mb-3 grid max-h-64 grid-cols-3 gap-1 overflow-y-auto">
        {featured.map(region => {
          const item = design?.region === region ? design : options.find(entry => entry.region === region);
          if (!item) return null;
          return <button key={region} type="button" disabled={busy} aria-pressed={item === design}
            className="flex min-w-0 flex-col items-center rounded-lg p-2 text-xs hover:bg-raised-hover aria-pressed:bg-raised aria-pressed:ring-1 aria-pressed:ring-accent"
            onClick={() => void choose("home", region + ":" + item.variant)}>
            <House design={item}/>{names.of(region)}
          </button>;
        })}
      </div>}
      <div className="flex items-center justify-between">Ken · {t("botIdentity.crop.mascot")}
        <button type="button" className="ui-button" disabled={busy || !icons.mascot}
          onClick={() => void choose("mascot", "")}>{t("model.effort.default")}</button>
      </div>
      <AnimalGallery selected={icons.mascot} disabled={busy} onSelect={id => void choose("mascot",id)} />
    </>}
  </details>;
}

function House({ design }: { design: typeof homes.designs[number] }) {
  const palette = design.colors.light;
  return <svg width="36" height="36" viewBox="0 0 32 32" aria-hidden="true"
          stroke={"#" + palette.stroke} strokeLinecap="round" strokeLinejoin="round">
          {design.paths.map(({role,path}, i) => <path key={i} d={path}
            strokeWidth={role === "line" ? 1.2 : role === "trim" ? 1.3 : 1.65}
            fill={role === "line" ? "none" : "#" + palette[role === "accent" || role === "roof" ? role : "wall"]} />)}
        </svg>;
}
