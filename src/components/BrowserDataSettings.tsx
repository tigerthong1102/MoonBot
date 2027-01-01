import { ActionIcon } from "@/components/ActionIcon";
import { BrowserAccountHistory } from "./BrowserAccountHistory";
import { AttachmentStorageSettings } from "./AttachmentStorageSettings";
import { BrowserProfileImport } from "./BrowserProfileImport";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { readConversations } from "@/lib/browser-backup";
import { api, ApiError } from "@/state/api";
import { useStoreSelector } from "@/state/store-select";
import { useSettingsShell } from "./settings/settings-shell";
import { SettingRow, SettingsField, SettingsGroup, SettingsLinkRow, SettingsRows } from "./SettingsPrimitives";
import { copy } from "./BrowserWorkspaceSettings";
import { Select } from "./Select";

type DataStats={messages:number;last:number|null;notes:number;bytes:number;recent:Array<{started:number;state:string}>};
export function WebData(){
  const {go}=useSettingsShell();
  const [stats,setStats]=useState<DataStats|null>();
  const [request,refresh]=useState(0);
  useEffect(()=>{
    let live=true;
    void api<DataStats>("/api/web/data").then(s=>{if(live)setStats(s);},()=>{if(live)setStats(null);});
    return ()=>{live=false;};
  },[request]);
  return <>
    <SettingsGroup label={t("settings.data.storage")} block="storage" actions={
      <button type="button" className="settings-quiet" onClick={()=>{setStats(undefined);refresh(v=>v+1);}} title={t("planUsage.refresh")}><ActionIcon label={t("planUsage.refresh")} name="RefreshCw" /></button>}>
      {stats===null?<p role="alert">{t("settings.account.connectionFailed")}</p>:!stats?"…":<SettingsRows>
        <SettingRow title={copy("Messages","Tin nhắn")}>{stats.messages.toLocaleString()}</SettingRow>
        <SettingRow title={copy("Message data","Dung lượng tin nhắn")}>{stats.bytes.toLocaleString()} B</SettingRow>
        <AttachmentStorageSettings key={request} />
        <SettingRow title={copy("Saved notes","Ghi nhớ đã lưu")}>{stats.notes.toLocaleString()}</SettingRow>
        {stats.last && <SettingRow title={copy("Last message","Tin nhắn gần nhất")}><span className="text-sm">{new Date(stats.last).toLocaleString()}</span></SettingRow>}
        <SettingsLinkRow title={t("settings.page.importExport")} onClick={()=>go("transfer")}/>
        <SettingsLinkRow title={t("settings.general.privacy")} onClick={()=>go("privacy")}/>
      </SettingsRows>}
    </SettingsGroup>
    <BrowserAccountHistory/>
    {stats && <SettingsGroup label={copy("Recent AI requests","Yêu cầu AI gần đây")} block="activity">
      {stats.recent.length?<SettingsRows>{stats.recent.map(({started,state},i)=>
        <SettingRow key={i} title={new Date(started).toLocaleString()}>{state==="done"?copy("Completed","Hoàn tất"):state==="running"?copy("Started","Đã bắt đầu"):copy("Failed","Thất bại")}</SettingRow>)}</SettingsRows>:
        <p className="text-sm text-ink-secondary">{copy("No requests yet.","Chưa có yêu cầu.")}</p>}
    </SettingsGroup>}
  </>;
}
export function WebTransfer(){
  const bots=useStoreSelector(s=>s.bots).filter(b=>!b.hidden && !("archivedAt" in b && b.archivedAt));
  const [target,change]=useState("");
  const botId=target||bots[0]?.id;
  const [list,load]=useState<ReturnType<typeof readConversations>>([]);
  const [index,choose]=useState(0);
  const [error,fail]=useState("");
  const [busy,setBusy]=useState(false);
  const [done,finish]=useState(false);
  const item=list[index];
  async function read(file:File){
    load([]);finish(false);fail("");choose(0);setBusy(true);
    try{
      if (file.size>24*1024*1024) throw Error();
      load(readConversations(await file.text()));
    }catch{fail(copy("Choose a StartupBot web backup with messages (up to 24 MB).","Chọn bản sao StartupBot web có tin nhắn, tối đa 24 MB."));}
    finally{setBusy(false);}
  }
  async function restore(){
    if(!botId||!item||busy)return;
    setBusy(true);fail("");
    try{
      const body=JSON.stringify({owner:item.owner,botId,title:item.title,messages:item.messages});
      if(item.messages.length>500||new Blob([body]).size>1024*1024){
        fail(copy("Select a conversation with at most 500 messages and 1 MB.","Chọn cuộc trò chuyện tối đa 500 tin nhắn và 1 MB."));return;
      }
      await api("/api/web/import",{method:"POST",body});
      finish(true);
    }catch(e){fail(e instanceof ApiError && e.status===409?copy("Already imported into this bot.","Bạn đã nhập vào bot này."):
      copy("Could not import. Check the file and sign in to the original account.","Không thể nhập. Hãy kiểm tra tệp và đăng nhập đúng tài khoản đã xuất dữ liệu."));}
    finally{setBusy(false);}
  }
  return <>
    <SettingsGroup label={t("settings.data.bringIn")} block="bring-in"
      description={copy("Choose your own web backup. Import the selected branch as a new text conversation. Existing chats and settings stay unchanged.","Chọn bản sao web của chính bạn. Nhánh được chọn sẽ tạo thành cuộc trò chuyện văn bản mới. Các cuộc trò chuyện và cài đặt cũ vẫn được giữ.")}>
      <SettingsRows><div className="grid min-w-0 gap-4 p-4 text-sm">
        <input data-web-file="" type="file" accept=".json,application/json" aria-label={t("backup.import")} disabled={busy}
          className="min-h-10 w-full min-w-0 file:me-2 file:rounded-lg file:bg-inset file:px-3 file:py-2" onChange={e=>{const f=e.target.files?.[0];if(f)void read(f);}}/>
        {item && <>
          <SettingsField label={copy("Conversation","Cuộc trò chuyện")}>
            <Select value={String(index)} disabled={busy} aria-label={copy("Conversation","Cuộc trò chuyện")} className="min-w-0"
              onChange={e=>{choose(Number(e.target.value));finish(false);fail("");}}>
              {list.map((c,i)=><option value={String(i)} key={i}>{c.label} ({c.messages.length})</option>)}
            </Select>
          </SettingsField>
          <SettingsField label={copy("Import into","Nhập vào")}>
            <Select value={botId} disabled={busy} aria-label={copy("Import into","Nhập vào")} className="min-w-0"
              onChange={e=>{change(e.target.value);finish(false);fail("");}}>
              {bots.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </SettingsField>
          <p className="line-clamp-3 break-words text-ink-secondary" dir="auto">{item.messages[0].text.slice(0,200)}</p>
          <button type="button" className="ui-button ui-button-lg justify-self-start" disabled={done||!botId||busy} data-web-import="" onClick={()=>void restore()}>{t("backup.import")}</button>
        </>}
        {done&&<p role="status">{copy("Added a new conversation.","Đã thêm cuộc trò chuyện mới.")}</p>}
        {error&&<p role="alert" className="text-danger">{error}</p>}
      </div></SettingsRows>
    </SettingsGroup>
    <SettingsGroup label={t("settings.data.takeOut")} block="take-out">
      <SettingsRows><SettingRow title="JSON" subtitle={t("browserNotice.export")}>
        <a className="settings-quiet" href="/api/web/export" download>{t("sidebar.backup.export")}</a>
      </SettingRow></SettingsRows>
    </SettingsGroup>
    <BrowserProfileImport/>
  </>;
}
