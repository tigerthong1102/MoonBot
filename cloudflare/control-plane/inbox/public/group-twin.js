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
      const { twin, canInvite, canRemove, mandate } = await api(endpoint);
      if (!active() || !panel.isConnected || !panel.open || generation !== request) return;
      function change(key, action, stamp) {
        return button(t(key), async () => {
          if (!active() || !panel.isConnected) return;
          ++request;
          await api(endpoint, { action, actor, ...(stamp !== undefined && { stamp }) });
          if (!active()) return;
          status(t(action === "remove" ? "personalInbox.groupTwinRemoved" : "personalInbox.groupTwinInvited"));
          await refresh();
        });
      }
      content.replaceChildren();
      if (twin) {
        content.append(node("p", t("personalInbox.groupTwinOwner", { owner: twin.email })));
        const labels = groupMissionLabels(mandate, t);
        if (labels) {
          content.append(node("strong", mandate.name), node("p", mandate.instructions), node("p", labels.join(" · ")));
          if (mandate.context !== "none" && mandate.provider?.name && mandate.provider.model && mandate.provider.destination) {
            content.append(node("p", t("personalInbox.groupMissionHistoryPermission", mandate.provider)));
            const key = mandate.historyAllowed ? "personalInbox.groupMissionHistoryStop" : "personalInbox.groupMissionHistoryAllow";
            content.append(button(t(key), async () => {
              if (!active() || !panel.isConnected) return;
              ++request;
              await api(endpoint, { action: "history", actor, grant: mandate.id, enabled: !mandate.historyAllowed });
              if (active() && panel.isConnected && panel.open) await render();
            }));
          }
        }
        if (canRemove && typeof twin.stamp === "string") {
          if (!labels) content.append(node("p", t("personalInbox.groupTwinSetup")));
          content.append(change("personalInbox.groupTwinRemove", "remove", twin.stamp));
        }
      } else {
        content.append(node("p", t("personalInbox.groupTwinEmpty")));
        if (canInvite) content.append(change("personalInbox.groupTwinInvite", "invite"));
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

export function groupTwinInviteSuggestion({ draft, control, group, api, refresh, status, fail, t }) {
  let request = 0, offered, busy = false;
  function reset() {
    request++;
    offered = undefined;
    control.hidden = true;
  }
  const current = (target) => {
    const room = group();
    return !!room && room.id === target?.id && room.account === target.account;
  };
  draft.addEventListener("input", async () => {
    const target = group();
    if (!target || !isPartialGroupTwinMention(draft.value)) { reset(); return; }
    if (busy || current(offered)) return;
    const generation = ++request;
    try {
      const result = await api("rooms/" + encodeURIComponent(target.id) + "/twin");
      if (generation !== request || !current(target) || !isPartialGroupTwinMention(draft.value)) return;
      offered = result.canInvite && !result.twin ? target : undefined;
      control.hidden = !offered;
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
      await api("rooms/" + encodeURIComponent(target.id) + "/twin", { action: "invite", actor: target.account });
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
  return { reset, available: () => !busy && !control.hidden && !control.disabled && current(offered) };
}
