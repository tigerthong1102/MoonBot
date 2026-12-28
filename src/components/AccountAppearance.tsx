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
  const palette = design?.colors.light;
  const names = new Intl.DisplayNames([intlLocale()], {type:"region"});
  return <details className="my-2 min-w-0 rounded-xl border border-hairline/50 p-3 text-start text-sm"
    onToggle={event => { if (event.currentTarget.open) refresh(); }}>
    <summary className="cursor-pointer">{t("settings.section.appearance")} · {t("computer.android.home")} / Ken</summary>
    {failed && <p role="alert" className="mt-2 text-danger">{t("settings.account.connectionFailed")}
      <button type="button" className="ui-button" onClick={refresh}>{t("common.tryAgain")}</button></p>}
    {icons && <>
      <div className="my-3 flex min-w-0 items-center gap-2">
        {design && palette && <svg width="36" height="36" viewBox="0 0 32 32" aria-hidden="true"
          stroke={"#" + palette.stroke} strokeLinecap="round" strokeLinejoin="round">
          {design.paths.map(({role,path}, i) => <path key={i} d={path}
            strokeWidth={role === "line" ? 1.2 : role === "trim" ? 1.3 : 1.65}
            fill={role === "line" ? "none" : "#" + palette[role === "accent" || role === "roof" ? role : "wall"]} />)}
        </svg>}
        {t("computer.android.home")}
        <Select className="min-w-0 flex-1" aria-label={t("computer.android.home")} value={icons.home} disabled={busy}
          onChange={event => void choose("home", event.target.value)}>
          <option value="">{t("model.effort.default")}</option>
          {homes.designs.map(({region,variant,name}) => <option key={region+":"+variant} value={region+":"+variant}>
            {region === "001" ? name : names.of(region) + " · " + name}
          </option>)}
        </Select>
      </div>
      <div className="flex items-center justify-between">Ken · {t("botIdentity.crop.mascot")}
        <button type="button" className="ui-button" disabled={busy || !icons.mascot}
          onClick={() => void choose("mascot", "")}>{t("model.effort.default")}</button>
      </div>
      <AnimalGallery selected={icons.mascot} disabled={busy} onSelect={id => void choose("mascot",id)} />
    </>}
  </details>;
}
