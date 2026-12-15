import { t } from "@/lib/i18n";
import type { PhoneDevice } from "@/lib/companion-types";
import { Switch } from "./SettingsPrimitives";

export function PhoneControlSwitches({ device, busy, onDesktop, onBrowser }: {
  device: Pick<PhoneDevice, "cloudDesktopAccess" | "browserControlAccess"> & { name?: string };
  busy: boolean;
  onDesktop: () => void;
  onBrowser: () => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[14px] leading-5 text-ink">{t("remote.devices.desktopsTitle")}</div>
          <div className="mt-0.5 text-[13px] leading-[18px] text-ink-secondary">{t("remote.devices.desktopsLine")}</div>
        </div>
        <Switch
          checked={device.cloudDesktopAccess}
          aria-label={device.name ? t("remote.devices.desktopsAria", { name: device.name }) : t("remote.devices.desktopsTitle")}
          disabled={busy}
          data-phone-cloud-desktop=""
          onClick={onDesktop}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[14px] leading-5 text-ink">{t("remote.devices.browserTitle")}</div>
          <div className="mt-0.5 text-[13px] leading-[18px] text-ink-secondary">{t("remote.devices.browserLine")}</div>
        </div>
        <Switch
          checked={device.browserControlAccess === true}
          aria-label={device.name ? t("remote.devices.browserUseAria", { name: device.name }) : t("remote.devices.browserTitle")}
          disabled={busy}
          data-phone-browser=""
          onClick={onBrowser}
        />
      </div>
    </>
  );
}
