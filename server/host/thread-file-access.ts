// Modified for StartupBot.
import { KEPT_ORIGINALS_DIR } from "../attachment-originals.ts";
import { messageAttachmentName, messageFileRoots } from "../message-file.ts";
import { nativeFileCommentLinked, nativeFileCommentSnapshot, type NativeFileCommentRequest } from "../native-file-comment.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { Store } from "../store.ts";

interface ThreadFileDeps {
  store: Pick<Store, "messagesFor" | "botByThread" | "groupByThread" | "taskByThread" | "groupTaskByThread">;
  workspaceDir(botId: string): string;
  attachments: string;
  localAvailable: boolean;
  visibleThread(auth: RequestAuth, threadId: string): boolean;
}

export function createThreadFileAccess(deps: ThreadFileDeps) {
  const { store, workspaceDir, attachments: ATTACHMENTS_DIR } = deps;

  /** The name the person gave an attachment, from the newest of this thread's messages that carries its exact tag. */
  function attachmentNameInThread(threadId: string, path: string): string | null {
    const messages = store.messagesFor(threadId);
    for (let i = messages.length - 1; i >= 0; i--) {
      const text = messages[i]!.text;
      const name = text ? messageAttachmentName(text, path) : null;
      if (name) return name;
    }
    return null;
  }

  function messageFileRootsForThread(senderId: string, threadId: string): string[] {
    const directBot = store.botByThread(threadId);
    const group = directBot ? undefined : store.groupByThread(threadId);
    let pinnedCwd: string | null | undefined;
    let configuredCwd: string | undefined;
    if (directBot) {
      pinnedCwd = store.taskByThread(directBot.id, threadId)?.cwd;
      configuredCwd = directBot.cwd;
    } else if (group) {
      const task = store.groupTaskByThread(group.id, threadId);
      pinnedCwd = task ? task.pinnedCwd : group.threadId === threadId ? group.pinnedCwd : undefined;
      configuredCwd = group.cwd;
    }
    return messageFileRoots({
      senderWorkspace: workspaceDir(senderId),
      attachments: ATTACHMENTS_DIR,
      pinnedCwd,
      configuredCwd,
    });
  }

  async function nativeFileCommentAllowed(auth: RequestAuth, botId: string, body: NativeFileCommentRequest): Promise<boolean> {
    if (!deps.localAvailable || auth.kind !== "loopback" || !auth.companionDevice) return false;
    const { threadId, nativeFileComment: source, pointed: [comment] } = body;
    const linked = () => store.botByThread(threadId)?.id === botId && !store.groupByThread(threadId)
      && deps.visibleThread(auth, threadId)
      && nativeFileCommentLinked(store.messagesFor(threadId).find(message => message.id === source.sourceMessageId), comment.path);
    if (!linked()) return false;
    const roots = () => messageFileRootsForThread(botId, threadId).filter(root => root !== ATTACHMENTS_DIR);
    const selectedRoots = roots();
    const matched = await nativeFileCommentSnapshot(body, selectedRoots, [ATTACHMENTS_DIR, KEPT_ORIGINALS_DIR]);
    return matched && linked() && JSON.stringify(selectedRoots) === JSON.stringify(roots());
  }

  return { attachmentNameInThread, messageFileRootsForThread, nativeFileCommentAllowed };
}
