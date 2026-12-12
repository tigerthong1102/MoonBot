import { useState } from "react";
import { claudeSignedInText } from "@/lib/claude-sign-in";
import { t } from "@/lib/i18n";
import { useStoreSelector } from "@/state/store-select";

const actions = ["open", "login", "status", "logout"] as const;

export function ClaudeCodeTerminal() {
  const cloudHome = useStoreSelector((state) => state.config?.cloudHome === true);
  const [account, setAccount] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const desktop = typeof window === "undefined" ? undefined : window.ogb;
  if (cloudHome || desktop?.remoteClient?.active || !desktop?.openClaudeTerminal) return null;

  async function launch(action: typeof actions[number]) {
    setBusy(true);
    setFailed(false);
    setAccount(undefined);
    try {
      if (action === "status" && desktop?.readClaudeTerminalAccount) {
        const status = await desktop.readClaudeTerminalAccount();
        if (status) {
          setAccount(status.authenticated ? claudeSignedInText(status) : t("accounts.notSignedIn"));
          return;
        }
        setAccount(t("accounts.unknown"));
      }
      setFailed(!await desktop!.openClaudeTerminal!(action));
    }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <section className="mt-3 space-y-2 rounded-xl border border-hairline/50 p-3">
    <h3 className="text-[13px] font-medium text-ink">{t("claudeNative.title")}</h3>
    <p className="text-[12px] leading-relaxed text-ink-secondary">{t("claudeNative.billing")}</p>
    <div className="flex flex-wrap gap-1">
      {actions.map((key) => <button type="button" key={key} disabled={busy} className="ui-button" onClick={() => void launch(key)}>
        {t(`claudeNative.${key}`)}
      </button>)}
    </div>
    {account && <p role="status" className="text-[12px] text-ink-secondary">{account}</p>}
    {failed && <p role="alert" className="text-[12px] text-danger">{t("claudeNative.failed")}</p>}
    <a className="text-[12px] text-accent underline" href="https://code.claude.com/docs/en/setup" target="_blank" rel="noreferrer">{t("claudeNative.install")}</a>
  </section>;
}
