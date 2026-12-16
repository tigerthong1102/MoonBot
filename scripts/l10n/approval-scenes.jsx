import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { StoreContext } from "@/state/store";
import { ApprovalModeSelector } from "@/components/ApprovalModeSelector";
import { PendingApprovalActions, PendingApprovalPanel, pendingApprovals } from "@/components/PendingApproval";

const root = createRoot(document.getElementById("root"));
const state = { config: {}, bots: [], instances: [], groups: [] };
const bot = { id: "desk", threadId: "thread", name: "Studio International" };
const unexpected = () => { throw Error("Unexpected approval fixture action"); };
window.ogb = { remoteClient: { active: true } };
window.fetch = unexpected;

const command = "git status";
const cwd = "/work/projects/" + "InternationalOperations".repeat(3);
const cards = {
  session: { allowSession: true },
  key: { allowKey: "Bash:" + "Study/InternationalOperations".repeat(3) },
  command: { allowSession: true, commandAllowlist: { command, cwd, providerInstanceId: "claude" } },
  outbound: { tool: "COMPOSIO_PROXY_EXECUTE", outboundRequest: { tool: "COMPOSIO_PROXY_EXECUTE", app: "Studio" },
    heldCode: "approval.held.outbound", subtitle: "Studio · Sync\n{}" },
  longSite: { yourComputer: { app: "Chrome", site: "department." + "international".repeat(4) + ".example.invalid" }, tool: "use_your_computer" },
  computer: { yourComputer: { app: "Chrome", site: "calendar.example.invalid" }, tool: "use_your_computer" },
};

window.renderScene = async (code, view) => {
  if (document.querySelector("[data-approval-mode] [role=menu]")) {
    const trigger = document.querySelector("[data-approval-mode] > button");
    document.querySelector("[role=menu] button").focus();
    flushSync(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    if (document.activeElement !== trigger || trigger.getAttribute("aria-expanded") !== "false") throw Error("Lost menu focus");
  }
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  if (view.startsWith("menu")) {
    const wide = view === "menuWide";
    flushSync(() => root.render(
      <div style={{ padding: 16, display: "flex", height: "100%", alignItems: wide ? "start" : "end", justifyContent: "end" }}>
        <ApprovalModeSelector wide={wide} busy={wide} providerName="Codex" driverKind="codex"
          approvalMode="ask" menuDirection={wide ? "down" : "up"} align={wide ? "left" : "right"} onSelect={unexpected} />
      </div>
    ));
    const trigger = document.querySelector("[data-approval-mode] > button");
    flushSync(() => trigger.click());
    const menu = document.querySelector("[data-approval-mode] [role=menu]");
    if (!menu?.querySelector("[role=menuitemradio][aria-checked=true]") ||
      !menu.textContent.includes(t("approvalMode.full.label"))) throw Error("Missing mode choices");
  } else {
    const card = { title: "", subtitle: command, requestId: "qa", tool: "Bash", options: ["Allow", "Deny"], ...cards[view] };
    const [pending] = pendingApprovals([{ id: "a", role: "bot", at: 1, kind: "options", card }]);
    const props = { pending, threadId: bot.threadId, bot, onCancelTurn: unexpected, tag: "qa" };
    flushSync(() => root.render(<StoreContext.Provider value={{ state, dispatch: unexpected }}>
      <PendingApprovalPanel pending={pending} count={3} index={0} threadId={bot.threadId} botName={bot.name}
        actions={<PendingApprovalActions {...props} part="primary" />} more={<PendingApprovalActions {...props} part="more" />} />
    </StoreContext.Provider>));
    const panel = document.querySelector("[data-ask-card=approval]");
    if (panel.querySelectorAll("[data-qa-action]").length !== 2) throw Error("Missing approval controls");
    for (let i = 0; view === "command" && !panel.querySelector("[data-approval-scope]") && i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const hint = {
      session: t("approval.action.alwaysAllowSessionHint"),
      command: t("approval.action.alwaysAllowCommandHint", { cwd }),
      key: t("approval.action.stopAsking", { name: bot.name, key: card.allowKey }),
      outbound: t("approval.opaqueCode"),
      longSite: t("approval.yourComputer.detail", { name: bot.name }),
      computer: t("approval.yourComputer.detail", { name: bot.name }),
    }[view];
    if (card.yourComputer && panel.querySelector("[data-approval-site]")?.textContent !== card.yourComputer.site) throw Error("Changed permission site");
    if (!hint || !panel.innerText.replace(/[\u2066-\u2069]/gu, "").includes(hint)) throw Error("Missing context " + code + "/" + view);
    if (view === "command" || view === "outbound") flushSync(() => panel.querySelector("button[aria-expanded]").click());
  }
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
};
