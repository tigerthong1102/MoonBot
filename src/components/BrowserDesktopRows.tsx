import {DesktopButton} from "./BrowserDesktopButton";
import {useState} from "react";
import {BrowserTeach} from "./BrowserTeach";
import {Monitor} from "lucide-react";
import {activeLocale,t} from "@/lib/i18n";
import {desktopPlans} from "@/lib/browser-plans";
import type {SettingsPageId} from "./settings/settings-index";
import {SettingsGroup, SettingsRows} from "./SettingsPrimitives";

export function DesktopRow({name,anchor}:{name:string;anchor:string}){
  const native=anchor.startsWith("plan-") || [
    "pairing","phones-desktop","network","reach","local","developer","local-skills","desktops","proxy",
    "automation","logins","mausbot-mcp","cleanup","updates","startup","computer","folder","off-the-grid",
  ].includes(anchor);
  return <div data-settings-block={anchor} data-desktop-row="">
    <DesktopButton service={!native} label={name} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-4 py-2 text-start text-[14px] leading-5 hover:bg-menu-hover">
      <span className="min-w-0 wrap-anywhere">{name}</span><span className="flex shrink-0 items-center gap-1 text-[13px] text-ink-secondary"><Monitor size={15} aria-hidden="true"/>Desktop</span>
    </DesktopButton>
  </div>;
}
export function desktopRows(page:SettingsPageId):[string,string][] {
  const vi=activeLocale()==="vi";
  switch(page){
    case "overview":return [["address",vi?"Tên miền riêng":"Custom domain"]];
    case "devices":return [["pairing",t("remoteDesktop.title",{name:"StartupBot"})],["phones-desktop",t("devicesPage.add")],["network",t("devicesPage.network.title")],["reach",t("devices.route.wifi")]];
    case "ai":return [
      ...Object.entries(desktopPlans).map(([key,label]):[string,string]=>["plan-"+key,label]),
      ["plan-cli","Mistral Vibe · GitHub Copilot · MiniMax Code · Kiro · Qoder"],
      ["local","Ollama · LM Studio · Local AI"],
      ["cache",t("bot.keepWarm.title")],
      ["developer","Command Code · Devin · DeepSeek Harness · Muse Code · Hermes · Cline · pi · OMP"],
      ["custom","Amazon Bedrock · "+(vi?"Máy chủ API tùy chỉnh":"Custom endpoint")],
      ["other-apis","Cerebras · Greenference · ModelGo · Meta Muse"],
      ["continue-after-limit",t("settings.continueAfterLimit.title")],
      ["routing",t("settings.ai.routing")+" · Cloudflare Workers AI"],["ai-keys",t("settings.ai.otherServices")]];
    case "skills":return [["local-skills",vi?"Chạy lệnh và thao tác với tệp trên máy":"Run commands and work with local files"]];
    case "bots":return [["publish",t("template.publish")],["remote-teammates",t("settings.remoteTeammates.title")],
      ["members",t("settings.section.people")+" · "+(vi?"Mời thành viên và phân quyền":"Invite and manage members")],
      ["limits",t("settings.simple.more.limits")+" · "+(vi?"Lượt trả lời, thời gian và tác vụ song song":"Group turns, time and parallel tasks")],["early",t("settings.experimental.title")]];
    case "desktops":return [["built-in",t("settings.experimental.browser")],["desktops",t("settings.desktops.kinds")],
      ["proxy","Proxy · SOCKS5"],["automation",t("settings.desktops.automation")]];
    case "vault":return [["logins","1Password · Bitwarden"],["access",t("settings.section.botAccess")]];
    case "usage":return [];
    case "transfer":return [["mausbot-mcp","StartupBot MCP"],["company",vi?"Sao lưu và di chuyển toàn bộ không gian làm việc":"Full workspace backup and migration"]];
    case "data":return [["cleanup",vi?"Dọn nhật ký và tệp đính kèm trên máy":"Local log and attachment cleanup"]];
    case "features":return [["skill-burger",t("settings.features.skillBurger")]];
    case "account":return [["council","AI Council"]];
    case "app":return [];
    case "general":return [["startup",t("settings.openAtLogin.title")],["reports",t("computer.routines.title")]];
    case "appearance":return [];
    case "privacy":return [["off-the-grid",t("settings.privacy.offTheGrid.title")]];
    default:return [];
  }
}

export function BrowserDesktopRows({page}:{page:SettingsPageId}){
  const [teach,open]=useState(false);
  const items=desktopRows(page);
  if(!items.length)return null;
  return <>
    {page==="skills" && <SettingsRows><button type="button" data-teach-open="" className="flex min-h-12 w-full items-center px-4 text-start text-sm hover:bg-menu-hover" onClick={()=>open(true)}>{t("composer.teachTask")}</button>
      {teach&&<BrowserTeach initial="" messages={[]} close={()=>open(false)}/>}</SettingsRows>}
    <SettingsGroup block="desktop-options" label="StartupBot Desktop"><SettingsRows>
    {items.map(([anchor,name])=><DesktopRow key={anchor} anchor={anchor} name={name}/>)}
  </SettingsRows></SettingsGroup></>;
}
