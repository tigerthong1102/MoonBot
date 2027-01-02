import { AdminOnly } from "../../AdminOnly";
import { UsageSection } from "../../UsageSection";
import { StartupBotPlanStatus, useStartupBotPlan } from "../../StartupBotPlanStatus";
import { useSettingsShell } from "../settings-shell";

function AccountUsage() {
  const { ctx, place, go } = useSettingsShell();
  const local = ctx.admin && ctx.desktop && !ctx.client && !ctx.cloud && !ctx.team && place.kind === "computer";
  const plan = useStartupBotPlan(local);
  return local ? <StartupBotPlanStatus state={plan} openAccount={() => go("account", "mausbot-account")} /> : null;
}

export function SpendingPage() {
  return <div data-settings-block="summary" className="flex flex-col gap-6">
    <AdminOnly note="settings.adminOnly.usage">
      <AccountUsage />
      <UsageSection />
    </AdminOnly>
  </div>;
}
