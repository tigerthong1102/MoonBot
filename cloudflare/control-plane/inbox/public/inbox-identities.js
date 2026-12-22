export function inboxAuthorLabel(post, viewer, group, t) {
  if (post.directTwin) return "@AITwin." + post.directTwin;
  if (post.generatedReply) {
    return post.twinHandle ? "@AITwin." + post.twinHandle
      : t("personalInbox.generatedAttribution", { owner: post.author });
  }
  if (post.exactReply) return t("personalInbox.exactAttribution", { owner: post.author });
  if (post.botName) return t("personalInbox.botOwner", { bot: post.botName, owner: post.author });
  if (post.author.startsWith("@")) return post.author;
  if (group) return post.authorUsername ?? post.author;
  return post.author === viewer ? t("personalInbox.you") : post.author.split("@")[0];
}
