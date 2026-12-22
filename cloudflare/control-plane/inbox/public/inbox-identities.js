export function inboxAuthorLabel(post, viewer, group, t) {
  const handle = post.authorUsername || post.chatHandle || (post.author?.startsWith("@") && post.author.slice(1));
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
