import { useState } from "react";
import { X } from "lucide-react";
import { t } from "@/lib/i18n";
import { LazyAttachmentPreviewDialog } from "./AttachmentPreview";

export type BrowserPhotos = {
  photos: readonly string[];
  owners?: readonly (string | null | undefined)[];
  route?: string;
  reading: boolean;
  remove: (index: number) => void;
  extractText: () => void;
};

const action = "absolute -end-1 -top-1 grid size-9 place-items-center rounded-full text-white opacity-0 group-hover/photo:opacity-100 group-focus-within/photo:opacity-100 touch:size-11 touch:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent";
const icon = "grid size-6 place-items-center rounded-full bg-black/70 shadow-sm";

export function BrowserPictureTray({ photos, owners, reading, remove, route, extractText }: BrowserPhotos) {
  const [preview, setPreview] = useState<number | null>(null);
  // Keep each scan inside its source PDF. Its slot in the outgoing batch is still reserved.
  const images = photos.map((src, slot) => ({ src, slot })).filter(({ slot }) => !owners?.[slot])
    .map((image, i) => ({ ...image, name: t("chat.reply.image") + " " + (i + 1) }));
  if (!images.length) return null;
  const current = preview === null ? null : images[preview];
  return (
    <div data-browser-picture="" className="flex shrink-0 items-start gap-2">
      {images.map((image, index) => (
        <div key={index} className="group/photo relative size-[clamp(5.5rem,15dvh,7.5rem)] shrink-0">
          <button type="button" className="block size-full cursor-zoom-in overflow-hidden rounded-[14px] bg-inset ring-[0.5px] ring-ink/15 focus-visible:ring-2 focus-visible:ring-accent"
            aria-label={t("attach.previewAria", { name: image.name })} onClick={() => setPreview(index)}
            aria-description={[route, t("chat.file.privacy")].filter(Boolean).join(" · ")}>
            <img src={image.src} alt={image.name} className="size-full object-cover" draggable={false} />
          </button>
          <button type="button" disabled={reading} className={action}
            aria-label={t("common.delete") + " " + (index + 1)} onClick={() => remove(image.slot)}>
            <span className={icon}><X size={15} strokeWidth={2.5} aria-hidden="true" /></span>
          </button>
        </div>
      ))}
      {current && <LazyAttachmentPreviewDialog image={current} images={images.length > 1 ? images : undefined}
        initialIndex={preview ?? 0} onClose={() => setPreview(null)}
        onExtractText={reading ? undefined : () => { setPreview(null); extractText(); }} />}
    </div>
  );
}
