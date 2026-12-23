function authorHandle(post) {
  return post.authorUsername || post.chatHandle || (post.author?.startsWith("@") && post.author.slice(1));
}

export function inboxAuthorLabel(post, viewer, group, t) {
  const handle = authorHandle(post);
  if (post.botId && post.botName?.trim()) return post.botName.trim();
  const twin = post.directTwin || ((post.generatedReply || post.exactReply || post.botName === "AI Twin") &&
    (post.twinHandle || handle));
  if (twin) return post.twinName || "@AITwin." + twin;
  if (post.generatedReply || post.exactReply) return post.twinName || t("personalInbox.groupTwinTitle");
  if (post.botName?.trim()) return post.botName.trim();
  if (post.displayName) return post.displayName;
  if (handle) return "@" + handle;
  return !group && post.author === viewer ? t("personalInbox.you") : post.author?.split("@")[0] ?? "";
}

// A nickname is editable. Only build the account tag from roster IDs that
// the viewer already has. Never derive one from a name or an email address.
export function groupAccountTags(members) {
  const tags = new Map(), counts = new Map();
  for (const { id } of members) {
    if (!/^[a-f0-9]{8}-/i.test(id)) continue;
    const prefix = id.slice(0, 8).toUpperCase();
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  for (const { id, email, username } of members) {
    const prefix = id?.slice(0, 8).toUpperCase();
    if (counts.get(prefix) !== 1) continue;
    const tag = "#" + prefix;
    if (email) tags.set(email, tag);
    if (username) tags.set("@" + username, tag);
  }
  return tags;
}

export function groupAttribution(post, tags, t) {
  const handle = authorHandle(post) || post.twinHandle;
  const address = handle ? "@" + handle : undefined;
  const tag = tags.get(post.author) || tags.get(address);
  const bot = post.botId && post.botName;
  const twin = !bot && (post.generatedReply || post.exactReply || (post.botName === "AI Twin" && post.twinHandle));
  if (!bot && !twin && !post.botName && !post.displayName && handle) return;
  if (!address && !tag) return;
  // Never add a private email address to the visible label.
  const owner = address || tag;
  const full = bot ? t("personalInbox.botOwner", { bot, owner })
    : twin && handle ? "@AITwin." + handle : owner;
  return { tag:tag || owner, full, expanded:twin ? full : owner };
}

export function appendGroupAttribution(meta, attribution) {
  if (!attribution) return;
  const {tag, full, expanded} = attribution;
  const toggle = tag !== expanded && !meta.classList.contains("sr");
  const badge = document.createElement(toggle ? "button" : "bdi");
  badge.className = "account-tag";
  badge.dir = "auto";
  badge.textContent = meta.classList.contains("sr") ? full : tag;
  if (toggle) {
    badge.type = "button";
    badge.title = full;
    badge.setAttribute("aria-label", full);
    badge.setAttribute("aria-expanded","false");
    badge.onclick = event => {
      event.stopPropagation();
      const expand = badge.getAttribute("aria-expanded") !== "true";
      badge.setAttribute("aria-expanded", String(expand));
      badge.textContent = expand ? expanded : tag;
    };
  }
  meta.append(" ", badge);
}
