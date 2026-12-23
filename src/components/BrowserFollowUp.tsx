import { useState } from "react";
import { serverFetch } from "@/lib/relay-server";
import { t } from "@/lib/i18n";
import { nextOnReply, setNextOnReply } from "@/lib/browser-turns";
import { SettingRow, SettingsGroup, SettingsRows, Switch } from "./SettingsPrimitives";
import { copy } from "./BrowserWorkspaceSettings";

export function BrowserFollowUpRow(){
  const [on,set]=useState(nextOnReply);
  const [error,fail]=useState(false);
  return <SettingRow title={t("settings.followUp.title")}
    subtitle={copy("Queue one text message when you press Send during a reply. Editing the draft or leaving the chat cancels it. Off keeps your draft for manual sending.","Khi bạn bấm gửi lúc bot đang trả lời, giữ một tin nhắn chữ để gửi tiếp. Sửa nội dung hoặc rời cuộc trò chuyện sẽ hủy lệnh gửi. Khi tắt, bạn tự gửi bản nháp.")}>
    <Switch data-web-followup="" aria-label={t("settings.followUp.title")} checked={on} onClick={()=>{
      const ok=setNextOnReply(!on);fail(!ok);if(ok)set(!on);
    }}/>
    {error&&<span role="alert">{copy("Allow browser storage to save this preference.","Cần cho phép lưu dữ liệu trên trình duyệt.")}</span>}
  </SettingRow>;
}
export function BrowserUpdates(){
  const [state,set]=useState<"idle"|"checking"|"ready"|"latest"|"error">("idle");
  async function check(){
    if(state==="checking")return;
    set("checking");
    try{
      const current=document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/index-"]')?.src;
      const res=await serverFetch("/",{cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(12000)});
      if(!res.ok || !current || !res.headers.get("content-type")?.includes("text/html")) throw Error();
      const path=/<script\b[^>]*\bsrc=["'](\/assets\/index-[a-zA-Z0-9_-]+\.js)["']/.exec(await res.text())?.[1];
      if(!path) throw Error();
      set(new URL(path,location.origin).href===current?"latest":"ready");
    }catch{set("error");}
  }
  const status={
    idle:copy("Check for a newer version of the web app.","Kiểm tra phiên bản mới của ứng dụng web."),
    checking:copy("Checking…","Đang kiểm tra…"),
    ready:copy("Update available. Finish any replies, calls or edits before reloading.","Đã có bản mới. Hãy lưu chỉnh sửa, chờ trả lời và kết thúc cuộc gọi trước khi tải lại."),
    latest:copy("You’re using the latest web version.","Bạn đang dùng bản web mới nhất."),
    error:copy("Couldn’t check for updates. Try again later.","Chưa kiểm tra được phiên bản. Hãy thử lại sau."),
  };
  return <SettingsGroup label={t("settings.updates.title")} block="updates">
    <SettingsRows><SettingRow title="StartupBot" subtitle={<span role="status" data-web-version={state}>{status[state]}</span>}>
      {state==="ready"?<button className="settings-quiet" style={{minHeight:44}} type="button" onClick={()=>location.reload()}>{copy("Reload","Tải lại")}</button>:
        <button className="settings-quiet" type="button" data-web-update-check="" style={{minHeight:44}} disabled={state==="checking"} onClick={()=>void check()}>{copy("Check for updates","Kiểm tra bản mới")}</button>}
    </SettingRow></SettingsRows>
  </SettingsGroup>;
}
