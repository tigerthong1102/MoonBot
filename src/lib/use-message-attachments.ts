import { splitBrowserDocuments, type WebFileParts } from "../../shared/browser-documents";
import { useMemo } from "react";
import { webhookMessageView } from "./webhook-message";
import { attachmentImageUrl, splitTranscriptAttachments } from "./composer-attachments";
import { splitTranscriptCitations } from "./citations";
import { generatedPhotoPrompt, sentPictures } from "./browser-sent-pictures";

export function useMessageAttachments(user: boolean, raw: string, threadId?: string, sendId?: string, group = false, gallery?: { names: string[]; auto: boolean }, parts?: WebFileParts) {
  const documents = useMemo(() => import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && user && parts
    ? splitBrowserDocuments(raw, parts) : undefined, [user, raw, parts]);
  const text = documents?.display ?? raw;
  const webhookView = user && !group ? webhookMessageView(text) : null;
  const cited = user && !webhookView ? splitTranscriptCitations(text) : null;
  const attachments = user && !webhookView ? splitTranscriptAttachments(cited?.display ?? text) : null;
  const localImages = useMemo(() => {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" || !user || !threadId) return;
    if (gallery && !gallery.names.length) return;
    const local=sentPictures(threadId,sendId);
    if (local || !gallery?.names.length) return local;
    const urls=gallery.names.map(attachmentImageUrl);
    return urls.every((url): url is string => !!url) ? urls : undefined;
  }, [user, threadId, sendId, gallery]);
  const visibleText = generatedPhotoPrompt(localImages) || (localImages && gallery?.auto) ? "" : webhookView?.task ?? attachments?.display ?? text;
  const hasInlineMedia = Boolean(documents || localImages?.length);
  const hasAttachments = Boolean(hasInlineMedia || cited?.citations.length || (attachments && (attachments.images.length || attachments.files.length)));
  return { documents: documents?.files, hasInlineMedia, webhookView, cited, attachments, localImages, visibleText, hasAttachments };
}
