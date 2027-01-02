import { useState } from "react";
import { AtSign, Building2, Check, CheckCircle2, CircleAlert, LockKeyhole, Search, Unlink, UserCheck } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { relativeTime } from "@/lib/memory";
import { businessWorkTarget, type MyWorkItem, type MyWorkReason } from "@/lib/team-work-queue";
import { useBusinessWork } from "@/lib/use-business-work";
import { AttentionFace, isOpenThread, type AttentionThread, type BotFace, type OpenThread } from "../SidebarBotActivity";
import { Select } from "../Select";
import { SidebarPopoverMenu, type SidebarMenuItem } from "../SidebarPopoverMenu";

const REASON_META: Record<
  MyWorkReason,
  {
    labelKey: "inbox.myWork.reason.approval" | "inbox.myWork.reason.assigned" | "inbox.myWork.reason.mention";
    Icon: typeof CircleAlert;
  }
> = {
  approval: { labelKey: "inbox.myWork.reason.approval", Icon: CircleAlert },
  assigned: { labelKey: "inbox.myWork.reason.assigned", Icon: UserCheck },
  mention: { labelKey: "inbox.myWork.reason.mention", Icon: AtSign },
};

export function MyWorkList({
  items,
  allItems = items,
  faces,
  now,
  current,
  departments,
  departmentFilter,
  onDepartmentChange,
  onOpen,
  onSettings,
}: {
  items: readonly MyWorkItem[];
  allItems?: readonly MyWorkItem[];
  faces: readonly BotFace[];
  now: number;
  current?: OpenThread;
  departments: readonly string[];
  departmentFilter: string;
  onDepartmentChange: (next: string) => void;
  onOpen: (entry: AttentionThread) => void;
  onSettings: () => void;
}) {
  const activeDept = departmentFilter === "all" || departments.includes(departmentFilter) ? departmentFilter : "all";
  const { business, locked } = useBusinessWork();
  const showSettings = locked && allItems.some(item => businessWorkTarget(item.entry));
  const [selection, select] = useState<{ revision: number; value: string }>();
  const companiesOf = (item: MyWorkItem) => business?.links.get(businessWorkTarget(item.entry) ?? "");
  const linked = new Set<string>();
  if (business?.links.size) {
    for (const item of allItems) for (const id of companiesOf(item) ?? []) linked.add(id);
  }
  const filter = selection && selection.revision === business?.scopeRevision && linked.size > 0 &&
    (selection.value === "none" || linked.has(selection.value)) ? selection.value : "";
  const visible = items.filter(item => (activeDept === "all" || item.department === activeDept) &&
    (!filter || (filter === "none" ? !companiesOf(item)?.size : companiesOf(item)?.has(filter))));
  const EmptyIcon = allItems.length ? Search : CheckCircle2;

  return (
    <div data-inbox-my-work className="flex min-h-0 flex-1 flex-col px-1.5 pb-1.5">
      {(showSettings || departments.length > 1 || linked.size > 0) && (
        <div className="mb-1.5 flex gap-2 px-[7px]">
          {showSettings && <button type="button" data-work-settings="" className="ui-button ui-button-ghost min-w-0"
            title={t("kenGoal.company.privateNote")} onClick={onSettings}>
            <LockKeyhole size={14} aria-hidden="true" />
            <span className="truncate">{t("settings.title")} · {t("kenGoal.company.back")}</span>
          </button>}
          {business && linked.size > 0 && (
            <Select key={business.revision} variant="quiet" size="sm" className="flex-1" data-my-work-company-filter
              aria-label={t("kenGoal.company.title")} value={filter}
              onChange={event => select({ revision: business.scopeRevision, value: event.target.value })}>
              <option value="">{t("kenGoal.company.back")}</option>
              <option value="none">{t("canvasComputers.unassigned")}</option>
              {[...business.companies].map(([id, label]) => linked.has(id) && <option key={id} value={id}>{label}</option>)}
            </Select>
          )}
          {departments.length > 1 && <Select variant="quiet" size="sm" className="flex-1" data-my-work-dept-filter aria-label={t("inbox.myWork.departments")}
            value={activeDept} onChange={(event) => onDepartmentChange(event.target.value)}>
            <option value="all">{t("automations.allDepartments")}</option>
            {departments.map((dept) => <option key={dept} value={dept}>{dept}</option>)}
          </Select>}
        </div>
      )}

      {business?.failed && <p role="alert" className="px-2.5 py-1.5 text-[13px] text-danger">{t("settings.aiTwin.saveError")}</p>}
      {visible.length === 0 ? (
        <div data-my-work-empty className="flex flex-col items-center gap-3 px-4 py-10 text-center">
          <EmptyIcon size={22} aria-hidden="true" className="text-ink-tertiary" />
          <p className="text-[14px] font-medium text-ink">{allItems.length ? t("chat.find.noResults") : t("inbox.myWork.empty")}</p>
        </div>
      ) : (
        <ul aria-label={t("inbox.myWork.tab")} className="flex flex-col">
          {visible.map((item) => {
            const { labelKey, Icon } = REASON_META[item.reason];
            const when = item.updatedAt > 0 ? relativeTime(item.updatedAt, now) : "";
            const active = isOpenThread(item.entry, current);
            const target = business && businessWorkTarget(item.entry);
            const company = business && target && companyNames(business, target);
            const where = [company, item.ownerLabel, item.department].filter(Boolean).join(" · ");
            return (
              <li key={item.key} data-my-work-item={item.key} data-my-work-reason={item.reason} className="flex items-center">
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  title={[item.title, t(labelKey), where].filter(Boolean).join(" · ")}
                  onClick={() => onOpen(item.entry)}
                  className={cn(
                    "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-raised/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60",
                    active && "bg-raised/70",
                  )}
                >
                  <span className="mt-px shrink-0" aria-hidden="true">
                    <AttentionFace entry={item.entry} faces={faces} Icon={Icon} iconClass={item.reason === "approval" ? "text-warning" : "text-ink-secondary"} />
                  </span>
                  <span className="min-w-0 flex-1 space-y-px">
                    <span className="flex items-baseline gap-1.5">
                      <span className="min-w-0 truncate text-[13px] font-medium text-ink">{item.title}</span>
                      {when && <span className="ms-auto shrink-0 ps-1 text-[12px] tabular-nums text-ink-tertiary">{when}</span>}
                    </span>
                    <span className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4">
                      <span data-my-work-item-reason className={cn("shrink-0 font-medium", item.reason === "approval" ? "text-warning" : "text-ink-secondary")}>{t(labelKey)}</span>
                      {where && <span data-my-work-item-dept={item.department} className="min-w-0 truncate text-ink-tertiary">{where}</span>}
                    </span>
                    {item.preview && <span className="block truncate text-[12px] leading-4 text-ink-tertiary">{item.preview}</span>}
                  </span>
                </button>
                {business && target && <CompanyMenu key={business.revision} business={business} title={item.title} target={target} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type BusinessWork = NonNullable<ReturnType<typeof useBusinessWork>["business"]>;

function companyNames(business: BusinessWork, target: string) {
  return Array.from(business.links.get(target) ?? [], id => business.companies.get(id)).join(" · ");
}

function CompanyMenu({ business, target, title }: {
  business: BusinessWork;
  target: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const linked = business.links.get(target);
  const label = [!linked && t("task.link"), t("kenGoal.company.title"), companyNames(business, target)].filter(Boolean).join(" · ");
  const items: SidebarMenuItem[] = !open ? [] : [...business.companies].map(([id, name]) => {
    const checked = !!linked?.has(id);
    const paused = business.paused.has(id);
    return {
      key: id, label: name, wrap: true, checked, multiple: true, disabled: business.busy || (paused && !checked),
      subtitle: paused ? t("automations.status.paused") : undefined,
      trailing: checked && <Check size={16} aria-hidden="true" />,
      onSelect: () => void business.toggle(target, id),
    };
  });
  if (open && linked?.size) items.push({
    key: "unlink", separatorBefore: true, label: linked.size > 1 ? t("notifications.clearAll") : t("task.removeLink"),
    icon: <Unlink size={16} aria-hidden="true" />,
    disabled: business.busy, onSelect: () => void business.toggle(target, null),
  });
  return <SidebarPopoverMenu items={items} onOpenChange={setOpen} ariaLabel={label} align="end"
    triggerLabel={[label, title].join(" · ")} triggerTitle={label}
    triggerClassName="ui-icon-button ui-button-ghost text-ink-secondary"
    renderTrigger={() => <Building2 size={16} aria-hidden="true" />} />;
}
