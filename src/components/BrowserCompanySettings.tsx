import { useEffect, useId, useRef, useState } from "react";
import { profileMessage } from "@/lib/browser-company-messages";
import { leaveBusinessProfile } from "@/lib/leave-business-profile";
import { activeLocale, t } from "@/lib/i18n";
import { browserStorageOwner, serverFetch } from "@/lib/relay-server";
import { useStoreSelector } from "@/state/store-select";
import { companySelect } from "../../electron/opc-select.js";
import { languageAliases, languageCandidates } from "../../shared/localization/languages";
import languageNames from "../../shared/app-language-names.json";
import { SettingsFoldRow, SettingsGroup, SettingsRows } from "./SettingsPrimitives";

export function BrowserCompanySettings() {
  const email = useStoreSelector(s => s.config && "accountHistory" in s.config && s.config.accountHistory === true && s.config.profile?.email);
  return email ? <AccountCompanySettings key={email} /> : null;
}

export function AccountCompanySettings() {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const region = useRef<HTMLDivElement>(null);
  const owner = browserStorageOwner();
  if (!owner) return null;
  return <SettingsGroup block="business-profiles">
    <SettingsRows>
      <SettingsFoldRow id="business-profiles" panelId={panelId} title={t("browserCompany.businessProfiles")}
        open={open} onToggle={() => leaveBusinessProfile(region.current, () => setOpen(!open))}>
        {open && <div ref={region} className="px-4"><CompanyPanel key={owner} /></div>}
      </SettingsFoldRow>
    </SettingsRows>
  </SettingsGroup>;
}

function CompanyPanel() {
  const root = useRef<HTMLDetailsElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [attempt, retry] = useState(0);
  const [locale] = useState(() => activeLocale());
  useEffect(() => {
    const panel = root.current!;
    const owner = browserStorageOwner();
    const abort = new AbortController();
    let reset: (() => void) | undefined;
    const expire = () => {
      if (abort.signal.aborted) return;
      reset?.();
      abort.abort();
      setState("error");
    };
    const send = async (body: Record<string, unknown>, caller?: AbortSignal) => {
      const timeout = new AbortController();
      const signal = AbortSignal.any([abort.signal, timeout.signal, ...(caller ? [caller] : [])]);
      const checkOwner = () => {
        signal.throwIfAborted();
        if (!owner || owner !== browserStorageOwner()) {
          expire();
          throw new Error();
        }
      };
      const read = async () => {
        checkOwner();
        const response = await serverFetch("/api/web/business-profiles", {
          method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", signal,
          headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        checkOwner();
        if (!response.ok) {
          if ([401, 403].includes(response.status)) {
            expire();
            throw new Error();
          }
          const error = await response.json().catch(() => undefined);
          checkOwner();
          if (["history_changed", "account_changed"].includes(error?.error)) expire();
          throw Object.assign(new Error(), { code: error?.error, status: response.status });
        }
        const data = await response.json();
        checkOwner();
        return data;
      };
      const interrupted = new Promise<never>((_, reject) => {
        signal.onabort = () => reject(new Error());
      });
      const timer = setTimeout(() => timeout.abort(), 30_000);
      try {
        return await Promise.race([read(), interrupted]);
      } finally {
        clearTimeout(timer);
        signal.onabort = null;
      }
    };
    async function open() {
      const { opc, historyGeneration, scope } = await send({ action: "discover" });
      if (!opc) {
        if (!abort.signal.aborted) setState("unavailable");
        return;
      }
      if (!["pilot", "profiles", "export"].includes(opc) || !Number.isSafeInteger(historyGeneration) || historyGeneration < 0 || scope !== owner) throw new Error();
      const { installCompany } = await import("../../apps/ai-pilot/opc-ui.js");
      if (abort.signal.aborted || owner !== browserStorageOwner()) return;
      const profileLocale = languageCandidates(locale).map(tag => languageAliases[tag] ?? tag)
        .find(tag => Object.hasOwn(languageNames, tag)) ?? "en";
      const setup = installCompany({
        el: id => id === "opc" ? panel : panel.querySelector<HTMLElement>('[data-field="' + id + '"]')!,
        pdfText: async bytes => (await import("./knowledge/pdf-text")).pdfText(bytes),
        api: async (_, body, signal?: AbortSignal) => Response.json(await send({ ...body, scope, historyGeneration }, signal)),
        owner: browserStorageOwner, profilesOnly: true, languageNames, profileLocale, locale,
        companySelect, translate: profileMessage,
      });
      reset = setup;
      setup(opc);
      panel.open = true;
      setState("ready");
    }
    void open().catch(() => { if (!abort.signal.aborted) setState("error"); });
    return () => {
      abort.abort();
      panel.ontoggle = null;
      reset?.();
    };
  }, [locale, attempt]);
  return <>
    {state === "loading" && <span role="status" className="text-muted">{t("history.loading")}</span>}
    {state === "unavailable" && <p role="status">{t("browserCompany.unavailable")}</p>}
    {state === "error" && <div role="alert">
      <p>{t("settings.account.connectionFailed")}</p>
      <button type="button" className="ui-button" onClick={() => {
        setState("loading");
        retry(value => value + 1);
      }}>{t("kenGoal.company.retry")}</button>
    </div>}
    <details ref={root} hidden={state !== "ready"} className="wrap-anywhere py-2 text-sm [&_fieldset]:min-w-0 [&_fieldset]:py-2 [&_legend]:font-medium [&_summary]:cursor-pointer [&_summary]:py-3 [&_textarea]:w-full [&_textarea]:rounded-lg [&_textarea]:border [&_textarea]:border-hairline [&_textarea]:p-2 [&_input[type=checkbox]]:me-2 [&_input[type=checkbox]]:align-middle [&_button]:me-2 [&_button]:my-1 [&_button]:min-h-11 [&_input:not([type=checkbox])]:w-full [&_label]:my-2 [&_label]:block [&_input]:min-h-11 [&_input]:rounded-lg [&_input]:border [&_input]:border-hairline [&_input]:p-2 [&_select]:max-w-full [&_textarea]:w-full [&_pre]:whitespace-pre-wrap">
      <summary hidden data-field="opcTitle" />
      <div data-field="opcStatus" role="status" />
      <div data-field="opcContent" />
    </details>
  </>;
}
