import { useMemo } from "react";
import { webhookMessageView } from "./webhook-message";
import { splitTranscriptAttachments } from "./composer-attachments";
import { splitTranscriptCitations } from "./citations";
import { generatedPhotoPrompt, sentPictures } from "./browser-sent-pictures";

export function useMessageAttachments(user: boolean, text: string, threadId?: string, sendId?: string, group = false) {
  const webhookView = user && !group ? webhookMessageView(text) : null;
  const cited = user && !webhookView ? splitTranscriptCitations(text) : null;
  const attachments = user && !webhookView ? splitTranscriptAttachments(cited?.display ?? text) : null;
  const localImages = useMemo(() => import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && user && threadId
    ? sentPictures(threadId, sendId) : undefined, [user, threadId, sendId]);
  const visibleText = generatedPhotoPrompt(localImages) ? "" : webhookView?.task ?? attachments?.display ?? text;
  const hasAttachments = Boolean(localImages?.length || cited?.citations.length || (attachments && (attachments.images.length || attachments.files.length)));
  return { webhookView, cited, attachments, localImages, visibleText, hasAttachments };
}
