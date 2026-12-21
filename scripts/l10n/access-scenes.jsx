import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { StoreContext } from "@/state/store";
import { setTeamPeople } from "@/state/team-people";
import { ShareBotDialog } from "@/components/bot-access/ShareBotDialog";
import { PhoneAppsCard } from "@/components/bot-settings/PhoneAppsCard";

const root = createRoot(document.getElementById("root"));
const me = { name: "Ana", email: "ana@example.invalid", role: "admin", you: true };
const member = { name: "Kofi", email: "kofi@example.invalid", role: "member" };
const guest = { name: "Ana María", email: "ana.maria@example.invalid", role: "member" };
const team = { id: "team", name: "Studio International" };
const state = { config: { team }, bots: [], instances: [], groups: [] };
const noop = () => {};
setTeamPeople({ people: [me, member, guest], me, admin: true, needsYou: [] });
const phones = ["Pixel 9", "iPhone 16 Pro"].map((name, i) => ({
  key: String(i), registration: { name, capabilities: { messages: "granted", location: "granted", calendar: "granted" } },
}));
window.fetch = async input => {
  if (!String(input).endsWith("/api/phones")) throw Error("Unexpected fixture request");
  return Response.json({ phones });
};

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const level = view === "suggest" || view === "department" ? "none" : view;
  const bot = {
    section: view === "department" ? "International Operations" : undefined,
    id: "desk", threadId: "thread", name: "Studio", createdBy: me.email, yourAccess: "edit",
    access: { everyone: level, people: { [member.email]: "chat" } },
  };
  flushSync(() => root.render(<StoreContext.Provider value={{ state, dispatch: noop }}>
    {view === "phone"
      ? <div className="p-4"><PhoneAppsCard bot={bot} patch={noop} /></div>
      : <ShareBotDialog bot={bot} teamName={team.name} onClose={noop} onChanged={noop} />}
  </StoreContext.Provider>));
  if (view === "phone") {
    for (let i = 0; i < 60 && !document.querySelector("[data-testid=access-phone-apps]"); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (document.querySelectorAll("[data-testid=access-phone-apps] button").length !== 18 ||
        !document.body.textContent.includes(t("botAccess.phone.messagesHint"))) throw Error("Missing phone permissions");
  } else {
    if (level !== "edit") {
      const field = document.querySelector("[data-share-bot] input[role=combobox]");
      if (field?.labels?.[0]?.textContent !== t("botAccess.addPlaceholder")) throw Error("Missing recipient label");
      if (view === "suggest") {
        flushSync(() => field.focus());
        if (!document.querySelector("[data-share-suggestion]")) throw Error("Missing suggestions");
      }
    }
    const group = document.querySelector("[data-share-general]");
    if (group?.dataset.shareGeneral !== level) throw Error("Missing team access");
    const key = { none: "onlyAdded", view: "everyoneView", chat: "everyoneUse", edit: "everyoneEdit" }[level];
    const expected = bot.section
      ? t("newBot.audience.department", { department: bot.section })
      : t("botAccess." + key, { team: team.name });
    if (group.querySelector("button")?.textContent !== expected) throw Error("Wrong team access");
  }
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
};
