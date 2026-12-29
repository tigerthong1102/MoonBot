// Modified for StartupBot.
import { zaloMark } from "../../shared/zalo-mark.mjs";
import { useState } from "react";
import { bundledLogo, inkMark, lightTile, tileColour, type AppIconCard } from "@/lib/app-marks";
import type { AppLogo } from "@/lib/app-logos";
import { cn } from "@/lib/cn";

/** One connectable app as the Apps catalog lists it. */
export interface ToolkitCard {
  slug: string;
  label: string;
  blurb: string;
  logo: string | null;
  noAuth?: boolean;
  domain: string | null;
  categories?: string[];
}

export type IconCard = Pick<ToolkitCard, "logo" | "domain" | "label"> & { slug?: string | null };

/** Bundled or same-origin catalog assets keep connector discovery private. */
export function localIconSources(card: IconCard): string[] {
  return card.logo && /^\/assets\/[\w.-]+\.(?:svg|png|webp)$/i.test(card.logo) ? [card.logo] : [];
}

export function AppMark({ logo, className }: { logo: AppLogo; className?: string }) {
  if (logo === zaloMark) return (
    <svg viewBox="0 0 32 32" data-app-mark="" data-zalo-logo="" aria-hidden="true" className={cn("shrink-0", className)}>
      <rect width={32} height={32} rx={8} fill={`#${logo.hex}`} />
      <path d={zaloMark.bubble} fill="white" />
      <path d={logo.path} transform="translate(5 2)" fill={`#${logo.hex}`} />
    </svg>
  );
  const ink = inkMark(logo);
  return (
    <span data-app-mark="" className={cn("flex items-center justify-center", ink && "text-ink", className)}>
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-[78%]"><path d={logo.path} fill={ink ? "currentColor" : `#${logo.hex}`} /></svg>
    </span>
  );
}

export function LetterTile({ card, className }: { card: AppIconCard; className?: string }) {
  const colour = tileColour(card);
  return (
    <span data-letter-tile="" aria-hidden="true" style={{ backgroundColor: `#${colour}` }}
      className={cn("flex items-center justify-center font-semibold", lightTile(colour) ? "text-neutral-900" : "text-white", className)}>
      {card.label.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** An app's own mark when it ships with the app; else, while usage data is on, its logo, then its site's favicon; else
 * its initial on a tile in its colour. */
export function ServiceIcon({ card, className = "size-11" }: { card: IconCard; className?: string }) {
  const logo = bundledLogo(card);
  const sources = localIconSources(card);
  const [failed, setFailed] = useState(0);
  if (logo) return <AppMark logo={logo} className={cn("rounded-xl", className)} />;
  const src = sources[failed];
  if (src) {
    return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className={cn("rounded-xl object-contain", className)} onError={() => setFailed((count) => count + 1)} />;
  }
  return <LetterTile card={card} className={cn("rounded-xl text-[15px]", className)} />;
}
