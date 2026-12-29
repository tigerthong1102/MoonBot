import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api, ApiError } from "@/state/api";
import { useStoreSelector } from "@/state/store-select";
import { EMAIL_SLUG } from "../../../shared/email";
import type { BotApp } from "./useBotApps";

type BotIdentity = { id: string; name: string };
type Access = { disconnected: boolean; disconnectedRevision?: string };

/** A connected account and an Email grant do not clear the isolation of a restored bot. */
export function CloudMailboxApproval({ bot, apps }: {
  bot: BotIdentity;
  apps: Pick<BotApp, "slug" | "scope">[];
}) {
  // The server verifies a live, sole-owner session. The local desktop has its own mailbox controls.
  const personalServer = useStoreSelector(state => Boolean(state.config && !state.config.team &&
    (state.config.cloudHome === true || (typeof window !== "undefined" && !window.ogb))));
  const eligible = personalServer && typeof window !== "undefined" && !window.ogb?.remoteClient?.active && import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1"
    && apps.some(app => app.slug === EMAIL_SLUG && Boolean(app.scope));
  const owner = useOwnerOrAdmin(eligible);
  return eligible && owner === true ? <MailboxReview key={bot.id} bot={bot} /> : null;
}

function MailboxReview({ bot }: { bot: BotIdentity }) {
  const path = "/api/email/shared-access/" + encodeURIComponent(bot.id);
  const pending = useRef<AbortController | null>(null);
  const [revision, setRevision] = useState<string>();
  const [phase, setPhase] = useState<"hidden" | "review" | "saving" | "approved" | "refresh">("hidden");

  async function request(approval?: string) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setPhase(approval ? "saving" : "hidden");
    setRevision(undefined);
    try {
      const result = await api<Access>(path, {
        signal: controller.signal,
        ...(approval && { method: "PUT", body: JSON.stringify({ useShared: true, disconnectedRevision: approval }) }),
      });
      if (controller.signal.aborted) return;
      if (result.disconnected === false) setPhase(approval ? "approved" : "hidden");
      else if (!approval && result.disconnected === true && typeof result.disconnectedRevision === "string" && /^[0-9a-f]{64}$/.test(result.disconnectedRevision)) {
        setRevision(result.disconnectedRevision);
        setPhase("review");
      } else setPhase("refresh");
    } catch (error) {
      if (!controller.signal.aborted) {
        setPhase(error instanceof ApiError && (error.status === 401 || error.status === 403) ? "hidden" : "refresh");
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  useEffect(() => {
    void request();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [path]);

  if (phase === "hidden") return null;
  return <div className="flex min-w-0 flex-col gap-2 break-words px-3.5 py-3 text-[13px] text-ink-secondary">
    {phase === "approved" ? <p role="status">{t("botAddress.sharedApproved", { bot: bot.name })}</p>
      : phase === "refresh" ? <>
        <p role="alert">{t("botAddress.sharedRefresh")}</p>
        <button type="button" className="self-start underline" onClick={() => void request()}>{t("organization.refresh")}</button>
      </> : <>
        <p>{t("botAddress.sharedScope", { bot: bot.name })}</p>
        <button type="button" className="ui-button h-auto self-start whitespace-normal text-start" disabled={!revision}
          onClick={() => { if (revision) void request(revision); }}>
          {phase === "saving" ? t("common.checking") : t("botAddress.shared")}
        </button>
      </>}
  </div>;
}
