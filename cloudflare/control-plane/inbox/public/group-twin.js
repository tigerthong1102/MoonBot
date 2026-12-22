import { groupMissionLabels } from "./group-mission.js";
import { isPartialGroupTwinMention } from "./twin-generated-notice.js";

export function groupTwin({ room, actor, node, button, api, refresh, active, status, t }) {
  const panel = node("details", "");
  const content = node("div", "");
  panel.dataset.groupTwin = "";
  panel.append(node("summary", t("personalInbox.groupTwinTitle")), content);
  const endpoint = "rooms/" + encodeURIComponent(room.id) + "/twin";
  let request = 0;

  async function render() {
    const generation = ++request;
    try {
      const result = await api(endpoint);
      if (!active() || !panel.isConnected || !panel.open || generation !== request) return;
      async function apply(action, extra = {}) {
        if (!active() || !panel.isConnected) return;
        ++request;
        await api(endpoint, { action, actor, ...extra });
        if (!active()) return;
        status(t(action === "remove" ? "personalInbox.groupTwinRemoved" : "personalInbox.groupTwinInvited"));
        await refresh();
      }
      const change = (key, action, extra) => button(t(key), () => apply(action, extra));
      content.replaceChildren();
      const twins = result.twins ?? (result.twin ? [{ ...result.twin, canRemove: result.canRemove, mandate: result.mandate }] : []);
      for (const twin of twins) {
        const section = node("section", "");
        content.append(section);
        const mandate = twin.mandate;
        section.append(node("p", (twin.handle ? "@AITwin." + twin.handle + " · " : "") + t("personalInbox.groupTwinOwner", { owner: twin.email })));
        const labels = groupMissionLabels(mandate, t);
        if (labels) {
          section.append(node("strong", mandate.name), node("p", mandate.instructions), node("p", labels.join(" · ")));
          if (mandate.context !== "none" && mandate.provider?.name && mandate.provider.model && mandate.provider.destination) {
            section.append(node("p", t("personalInbox.groupMissionHistoryPermission", mandate.provider)));
            const key = mandate.historyAllowed ? "personalInbox.groupMissionHistoryStop" : "personalInbox.groupMissionHistoryAllow";
            section.append(button(t(key), async () => {
              if (!active() || !panel.isConnected) return;
              ++request;
              await api(endpoint, { action: "history", actor, grant: mandate.id, enabled: !mandate.historyAllowed });
              if (active() && panel.isConnected && panel.open) await render();
            }));
          }
        }
        if (twin.canRemove && typeof twin.stamp === "string") {
          if (!labels) section.append(node("p", t("personalInbox.groupTwinSetup")));
          section.append(change("personalInbox.groupTwinRemove", "remove", { stamp: twin.stamp }));
        }
      }
      const discussion = result.discussion;
      if (discussion) {
        const controls = node("section", "");
        controls.dataset.discussion = "";
        content.prepend(controls);
        const changeDiscussion = async (action, fields = {}) => {
          if (!active() || !panel.isConnected) return;
          ++request;
          await api(endpoint, { action, actor, ...fields });
          if (active() && panel.isConnected && panel.open) await render();
        };
        if (discussion.active) {
          controls.append(node("strong", t("personalInbox.botTopic") + " · " + discussion.step + "/" + discussion.turns),
            button(t("personalInbox.botCancel"), () => changeDiscussion("stopDiscussion")));
        } else {
          const participants = discussion.participants;
          controls.append(node("p", t("personalInbox.roundConsent")),
            button(t(discussion.mine ? "personalInbox.roundWithdraw" : "personalInbox.roundReady") +
              " · " + discussion.total + "/3", () => changeDiscussion("ready", { participants, enabled:!discussion.mine })));
        }
      }
      if (!twins.length) content.append(node("p", t("personalInbox.groupTwinEmpty")));
      if (result.canInviteMyTwin ?? result.canInvite) {
        content.append(change("personalInbox.groupTwinInvite", "invite", result.ownHandle ? { handle: result.ownHandle } : {}));
      }
    } catch {
      if (active() && panel.isConnected && panel.open && generation === request) {
        content.replaceChildren(node("p", t("personalInbox.unavailable")));
      }
    }
  }

  panel.ontoggle = () => {
    if (panel.open) void render();
    else { request++; content.replaceChildren(); }
  };
  return panel;
}

export function groupTwinInviteSuggestion({ draft, control, choices, group, api, refresh, status, fail, t }) {
  let request = 0, offered, busy = false;
  function reset() {
    request++;
    offered = undefined;
    control.hidden = true;
    choices?.replaceChildren();
  }
  const current = (target) => {
    const room = group();
    return !!room && room.id === target?.id && room.account === target.account;
  };
  draft.addEventListener("input", async () => {
    const target = group();
    if (!target || !isPartialGroupTwinMention(draft.value) || draft.value.endsWith(" ")) { reset(); return; }
    if (busy) return;
    const generation = ++request;
    try {
      const result = await api("rooms/" + encodeURIComponent(target.id) + "/twin");
      if (generation !== request || !current(target) || !isPartialGroupTwinMention(draft.value)) return;
      offered = (result.canInviteMyTwin ?? (result.canInvite && !result.twin)) ? { ...target, handle: result.ownHandle } : undefined;
      control.hidden = !offered;
      if (choices) {
        const value = draft.value.trim().toLowerCase();
        const buttons = (result.twins ?? []).filter(twin =>
          twin.owner !== target.account && twin.handle && ("@aitwin." + twin.handle).startsWith(value.replace(/^@twin/, "@aitwin"))).map(twin => {
          const mention = "@AITwin." + twin.handle;
          const select = document.createElement("button");
          select.textContent = mention;
          select.type = "button";
          select.className = "ui-button";
          select.setAttribute("aria-label", t("personalInbox.groupTwinAskNamed", { handle: twin.handle }));
          select.onclick = () => {
            if (control.disabled || !current(target) || !isPartialGroupTwinMention(draft.value)) return;
            reset();
            draft.value = mention + " ";
            draft.focus();
            draft.setSelectionRange(draft.value.length, draft.value.length);
            draft.dispatchEvent(new Event("input", { bubbles: true }));
          };
          return select;
        });
        choices.replaceChildren(...buttons);
      }
    } catch {
      if (generation === request) reset();
    }
  });
  control.onclick = async () => {
    const target = offered;
    if (busy || control.disabled || !current(target) || !isPartialGroupTwinMention(draft.value)) return;
    busy = true;
    const before = draft.value;
    reset();
    try {
      await api("rooms/" + encodeURIComponent(target.id) + "/twin", { action: "invite", actor: target.account, ...(target.handle && { handle: target.handle }) });
      if (!current(target)) return;
      if (draft.value === before) {
        draft.value = "";
        draft.dispatchEvent(new Event("input", { bubbles: true }));
      }
      draft.focus();
      status(t("personalInbox.groupTwinInvited"));
      await refresh();
    } catch (error) {
      if (current(target)) {
        fail(error);
        offered = target;
        control.hidden = !isPartialGroupTwinMention(draft.value);
      }
    } finally { busy = false; }
  };
  function focusSuggestion() {
    if (busy || control.disabled) return false;
    const choice = choices?.querySelector("button") ?? (!control.hidden && current(offered) ? control : null);
    choice?.focus();
    return Boolean(choice);
  }
  return { reset, focusSuggestion };
}
