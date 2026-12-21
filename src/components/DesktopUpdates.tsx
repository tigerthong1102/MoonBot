import { useChromeRail } from "@/lib/chrome-rail";
import { BrowserWhatsNew } from "./BrowserWhatsNew";

export function DesktopUpdates() {
  const rail = useChromeRail();
  if (!window.ogb?.personalAccount?.discovery || (rail?.available && rail.hidden)) return null;
  return <BrowserWhatsNew />;
}
