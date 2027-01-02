import { Coins, CreditCard, Sparkles } from "lucide-react";
import { billingPage } from "@/lib/web-billing";
import { activeLocale, t } from "@/lib/i18n";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";

export interface BrowserPlanEntry {
  title: string;
  allowance?: import("react").ReactNode;
  open(): void;
}

function planLinks() {
  const vi = activeLocale() === "vi";
  const portal = billingPage + "?lang=" + (vi ? "vi" : "en") + "&entry=web#";
  return [
    { section:"plans", label:t("paidChat.plans"), Icon:Sparkles },
    { section:"billing", label:t("paidChat.billing"), Icon:CreditCard },
    { section:"credits", label:t("paidChat.buyCredit"), Icon:Coins },
  ].map(item => ({ ...item, href: portal + item.section }));
}

export function browserPlanItems(current?: BrowserPlanEntry, compare?: () => void): SidebarMenuItem[] {
  return planLinks().map(({section, label, Icon, href}) => ({
    key:"browser-" + section, icon:<Icon size={16} aria-hidden="true" />, wrap:true,
    label: section === "plans" && current ? t("paidChat.planTitle", {plan:current.title}) : label,
    onSelect: () => {
      if (section === "plans" && current) return current.open();
      if (section === "plans" && compare) return compare();
      window.open(href, "_blank", "noopener,noreferrer");
    },
  }));
}

export function BrowserPlanLinks() {
  return <div className="mt-4 flex flex-wrap gap-x-3 border-t border-hairline pt-3 text-sm">
    {planLinks().map(({section, label, href}) =>
      <a key={section} className="inline-flex min-h-11 items-center text-accent hover:underline"
        href={href} target="_blank" rel="noopener noreferrer">{label} ↗</a>)}
  </div>;
}
