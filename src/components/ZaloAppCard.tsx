import "./zalo-type.css";
import { Plus } from "lucide-react";
import { t } from "@/lib/i18n";
import { matchesCatalogSearch } from "../../shared/app-suggestions";
import { zaloMark } from "../../shared/zalo-mark.mjs";
import { AppMark } from "./ServiceIcon";
import { useZaloConnect } from "./use-zalo-connect";

export function matchesZalo(search: string, category: string | null) {
  return (!category || ["communication", "social", "sales and crm"].includes(category.toLowerCase())) &&
    matchesCatalogSearch("Zalo Bot API Bot Manager Official Account OA OpenAPI Ken đơn hàng " + t("zaloConnect.title"), search);
}

export function ZaloAppCard({ web }: { web: boolean }) {
  const { open, dialog } = useZaloConnect("apps-zalo", true, false, web);
  if (!open) return null;
  return (
    <div data-native-card="zalo" className="min-w-0 rounded-xl hover:bg-raised/40">
      <button type="button" onClick={open} aria-label={t("zaloConnect.title")} aria-haspopup="dialog"
        className="flex min-h-[64px] w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 text-start text-ink">
        <AppMark logo={zaloMark} className="size-10" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Zalo</span>
          <span className="block text-ink-secondary">Zalo Bot API</span>
        </span>
        <span className="flex min-h-10 max-w-[50%] min-w-0 items-center justify-center gap-1 [overflow-wrap:anywhere] rounded-full bg-control px-3 py-2 font-medium motion-safe:transition-colors hover:bg-raised-hover max-sm:min-h-12">
          <Plus size={16} className="shrink-0" aria-hidden="true" />{t("connectors.action.connect")}
        </span>
      </button>
      {dialog}
    </div>
  );
}
