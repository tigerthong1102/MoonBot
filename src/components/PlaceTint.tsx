import type { WebSettings } from "./BrowserWorkspaceSettings";
import { SWATCH_COLOR } from "@/lib/cloud-extra";
import { useState, type CSSProperties } from "react";
import { bannerSrc, type BannerSummary } from "@/lib/place-banner";
import { placeTint, usePlaceLook } from "@/lib/place-look";
import { useStoreSelector } from "@/state/store-select";

/** What the top of the sidebar shows, first that applies: the workspace's banner picture (kept on its own server), the
 * place's colour, or nothing as it always was. Under the picture the colour waits for a picture that won't load, and
 * for reduced transparency, where the picture is never shown (styles.css .place-banner). */
export function PlaceTop({ banner, color, webPicture }: { webPicture?:string; banner: BannerSummary | null | undefined; color: unknown }) {
  const src = webPicture?.startsWith("data:image/jpeg;base64,/9j/") ? webPicture : bannerSrc(banner);
  const [broken, setBroken] = useState<string | null>(null);
  const picture = src && src !== broken ? src : null;
  const tint = placeTint(color);
  return <>
    {picture && <div aria-hidden="true" data-place-banner className="place-banner pointer-events-none absolute inset-x-0 top-0">
      <img src={picture} alt="" draggable={false} onError={() => setBroken(picture)} />
    </div>}
    {tint && <div aria-hidden="true" data-place-tint data-under-banner={picture ? "" : undefined} className="place-tint pointer-events-none absolute inset-x-0 top-0" style={tint as CSSProperties} />}
  </>;
}

/** The sidebar's own: this page's banner from its server's settings, and its place's colour from the app. */
export function PlaceTint() {
  const banner = useStoreSelector((state) => state.config?.workspaceBanner);
  const color=usePlaceLook()?.color;
  const prefs=useStoreSelector(state=>(state.config as {webSettings?:WebSettings}|null)?.webSettings);
  if(import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1"){
    const swatch=prefs?.sidebarSwatch;
    return <PlaceTop banner={null} color={swatch && SWATCH_COLOR[swatch]} webPicture={prefs?.sidebarPicture}/>;
  }
  return <PlaceTop banner={banner} color={color}/>;
}
