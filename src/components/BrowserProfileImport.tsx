import { t } from "@/lib/i18n";
import { Select } from "./Select";
import { useRef, useState } from "react";
import { api, ApiError } from "@/state/api";
import { holdsCredential, redactSecretsInText } from "../../shared/redact";
import { SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { copy } from "./BrowserWorkspaceSettings";

type Profile = {name:string;title:string;description:string;soul:string};
const limits = {name:100,title:500,description:500,soul:24000};
const safe = (s:string) => !holdsCredential(s) && redactSecretsInText(s) === s && !s.includes("«redacted ");
export function BrowserProfileImport(){
  const fileInput = useRef<HTMLInputElement>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [index, select] = useState(0);
  const [pending, wait] = useState(false);
  const [notice, inform] = useState("");
  const [error, fail] = useState("");
  const current = profiles[index];
  const permitted = current?.name.trim() && Object.values(current).every(safe) &&
    new TextEncoder().encode(current.soul).length<=24000 &&
    (Object.keys(limits) as (keyof Profile)[]).every(k=>current[k].length<=limits[k]);
  function reset(){
    if(fileInput.current) fileInput.current.value="";
    setProfiles([]); select(0); fail(""); inform("");
  }
  async function read(file:File){
    setProfiles([]);select(0);fail("");inform("");wait(true);
    try {
      if(file.size>4194304 || !/\.(json|md|txt)$/i.test(file.name)) throw Error();
      const {parseGrokExportWithConflicts}=await import("../../shared/grok-import");
      const text=await file.text();
      if(!safe(text)) throw Error();
      const {bots,conflicts}=parseGrokExportWithConflicts(text);
      if(conflicts.length || !bots.length) throw Error();
      setProfiles(bots.map(({name,title,description,instructions})=>({name,title,description,soul:instructions})));
    } catch {
      reset();
      fail(copy("Choose a valid Grok Bot export up to 4 MB. Remove secrets and conflicting versions first.","Hãy chọn tệp xuất Grok Bot tối đa 4 MB. Xóa khóa bí mật và các phiên bản xung đột trước khi nhập."));
    } finally { wait(false); }
  }
  async function save(){
    if(pending || !permitted) return;
    wait(true);fail("");
    try {
      await api("/api/bots",{method:"POST",body:JSON.stringify({...current, webImportProfile:true})});
      reset();
      inform(copy("Bot created","Đã tạo bot"));
    } catch(e){
      fail(e instanceof ApiError && e.status===409 ? copy("This profile already exists.","Hồ sơ này đã tồn tại.") :
        copy("Unable to create the bot. Check the fields and try again.","Chưa tạo được bot. Hãy kiểm tra các trường rồi thử lại."));
    } finally { wait(false); }
  }
  const labels={name:copy("Name","Tên"),title:copy("Role","Vai trò"),description:copy("Description","Mô tả"),soul:copy("Instructions","Hướng dẫn")};
  return <SettingsGroup label={copy("Import a Grok Bot profile","Nhập hồ sơ Grok Bot")} block="grok-profile">
    <SettingsRows><div data-profile-import="" className="grid min-w-0 gap-3 p-4 text-sm">
      <p>{copy("Review the four fields before creating a bot. Files stay in this browser. Connections, permissions, history and schedules are excluded.","Xem kỹ bốn trường trước khi tạo bot. Tệp chỉ được đọc trên trình duyệt này. Kết nối, quyền, lịch sử và lịch tự động sẽ không được nhập.")}</p>
      <input data-grok-file="" aria-label={copy("Grok Bot export","Tệp xuất Grok Bot")} className="min-h-10 w-full min-w-0" ref={fileInput} disabled={pending} type="file" accept=".json,.txt,.md" onChange={e=>{const f=e.target.files?.[0];if(f)void read(f);}}/>
      {current && <>
        {profiles.length>1 && <Select native size="lg" aria-label={copy("Profile","Hồ sơ")} className="w-full max-w-full" value={index} disabled={pending} onChange={e=>{select(Number(e.target.value));fail("");}}>
          {profiles.map((p,i)=><option key={i} value={i}>{i+1}. {p.name}</option>)}
        </Select>}
        {(Object.keys(labels) as (keyof Profile)[]).map(k=><label key={k} className="grid min-w-0 gap-1">
          {labels[k]}
          <textarea data-profile-field={k} dir="auto" rows={k==="soul"?6:k==="description"?2:1} className="min-h-11 w-full min-w-0 resize-y rounded-lg border border-current/20 bg-transparent p-2 text-base" disabled={pending}
            value={current[k]} onChange={e=>{setProfiles(profiles.map((p,i)=>i===index?{...p,[k]:e.target.value}:p));fail("");}}/>
        </label>)}
        <p className="text-ink-secondary">{t("browserNotice.import")}</p>
        {!permitted && <p role="alert">{copy("Check the name, field lengths and any secrets.","Kiểm tra tên, độ dài các trường và thông tin bí mật.")}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="ui-button ui-button-lg ui-button-primary" style={{minHeight:44}} data-create-profile="" disabled={pending||!permitted} onClick={()=>void save()}>{copy("Create bot","Tạo bot")}</button>
          <button type="button" className="settings-quiet" style={{minHeight:44}} disabled={pending} onClick={reset}>{copy("Cancel","Hủy")}</button>
        </div>
      </>}
      {notice&&<p role="status">{notice}</p>}
      {error&&<p role="alert" className="text-danger">{error}</p>}
    </div></SettingsRows>
  </SettingsGroup>;
}
