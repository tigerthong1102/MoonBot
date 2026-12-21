import { Menu, dialog } from "electron";

function choose(window, entries) {
  if (!entries.length) return null;
  return new Promise(resolve => {
    const menu = Menu.buildFromTemplate(entries.map(entry => ({
      label: entry.label.replace(/[\p{Cc}\p{Cf}]/gu, "").replaceAll("&", "&&").slice(0, 160),
      click: () => resolve(entry),
    })));
    menu.popup({ window, callback: () => resolve(null) });
  });
}

export function registerInboxSkills({ page, window, local, cloud, current, origin, bindings, translate }) {
  let busy = false;
  const identity = () => local(undefined, "/api/personal-inbox/bot-identity");
  page.ipc.handle("personal-inbox:choose-skill", async (event, input) => {
    const frame = event.senderFrame;
    const trusted = () => current() && frame && frame === page.mainFrame && new URL(frame.url).origin === origin;
    if (busy || !trusted() || typeof input?.account !== "string" || !input.account ||
      typeof input.bot !== "string" || typeof input.query !== "string" || input.query.length > 100) return null;
    busy = true;
    try {
      const { workspaceId } = await identity();
      const valid = async () => workspaceId && trusted() && (await cloud("me")).id === input.account &&
        (await identity()).workspaceId === workspaceId && trusted();
      if (!await valid()) return null;
      const records = () => Object.entries(bindings()).filter(([, row]) => row?.workspaceId === workspaceId &&
        row.owner === input.account && row.origin === origin && row.id === input.bot);
      const bound = () => records().map(([key, row]) => row.localBotId ?? key);
      const matches = input.bot ? bound() : [];
      const bots = (await local()).bots.filter(b => /^[\w-]+$/.test(b.id) && (!input.bot || matches.includes(b.id)));
      const library = { path: "/api/skills-library", label: translate("skills.library.title") };
      const sources = bots.map(b => ({ id:b.id, label:b.name, path:"/api/bots/" + b.id + "/skills" }));
      if (input.bot && sources.length !== 1) return { error:"unavailable" };
      if (!trusted()) return null;
      const source = input.bot ? sources[0] : await choose(window, [library, ...sources]);
      if (!source || !await valid()) return null;
      const { skills } = await local(undefined, source.path);
      const query = input.query.trim().toLowerCase();
      const entries = skills.filter(s => /^[a-z0-9-]{1,64}$/.test(s.name) && s.name.includes(query))
        .map(s => ({ label:s.name }));
      if (!entries.length) return { error:"no_matching_skill" };
      if (!trusted()) return null;
      const selected = entries.find(e => e.label === query) ?? await choose(window, entries);
      if (!selected || !await valid()) return null;
      // The remote inbox may receive only a document explicitly approved in native UI.
      const answer = await dialog.showMessageBox(window, {
        type:"question", message:translate("personalInbox.messages") + " · " + translate("publishedApps.card.preview"),
        detail:[origin, source.label, selected.label + "/SKILL.md"].join("\n"),
        buttons:[translate("native.common.cancel"), translate("publishedApps.card.preview")],
        defaultId:0, cancelId:0,
      });
      if (answer.response !== 1 || !await valid()) return null;
      if (input.bot && !bound().includes(source.id)) return null;
      const { text } = await local(undefined, source.path + "/" + selected.label);
      if (typeof text !== "string" || !await valid()) return null;
      return Buffer.byteLength(text) > 65536 ? { error:"share_too_large" } : { text };
    } catch {
      return { error:"unavailable" };
    } finally {
      busy = false;
    }
  });
}
