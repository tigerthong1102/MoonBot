import {createHash} from "node:crypto";
import {transcriptReply} from "../../shared/account-transcript.mjs";

export function currentTurn(db,owner,thread,last) {
  const row=db.prepare("SELECT id,state FROM mobile_turns WHERE owner=? AND thread=? ORDER BY created DESC,id DESC LIMIT 1").get(owner,thread);
  return row?.id===last && !["running","stopping"].includes(row.state);
}

// Only the authenticated browser worker can invoke this through the private binding.
// Use the existing account login and normal text send so invitation, billing,
// history, provider pins, and session revocation use the native checks.
export async function replyAccountTranscript(ledger,origin,local,identity,input) {
  const reply=transcriptReply(input);
  const {account,email,token}=identity;
  if (!reply || !account || !email || !token) return {status:400};
  ledger.requireOpen(account);
  const {db}=ledger;
  const {thread,id,prompt,last}=reply;
  const receipt=()=>{
    const row=db.prepare("SELECT thread,prompt,state FROM mobile_turns WHERE owner=? AND id=?").get(account,id);
    if (!row) return;
    return {status:row.thread===thread && row.prompt===prompt && ["complete","limited","computer_needed"].includes(row.state) ? 200 : 409};
  };
  const previous=receipt();
  if (previous) return previous;
  if (!currentTurn(db,account,thread,last)) return {status:409};
  const historyGeneration=db.prepare("SELECT generation FROM mobile_history_generations WHERE owner=?").get(account)?.generation ?? 0;
  const post=(path,headers,body)=>local(new Request(new URL(path,origin),{
    method:"POST",redirect:"manual",headers:{origin,"content-type":"application/json",...headers},body:JSON.stringify(body),
  }));
  const login=await post("/mobile/login",{authorization:"Bearer "+token},{client:"desktop-account",account,email});
  // The owned scheduler predates the mobile cookie rename. Never forward other
  // cookies or a review-session handle. Only accept the owned 32-byte token.
  const [,name,handle]=/^(__Host-startupbot-(?:mobile|erase))=([\w-]{43});/.exec(login.headers.get("set-cookie")??"") ?? [];
  await login.arrayBuffer();
  if (!login.ok || !handle) return {status:login.status===429 ? 429 : 403};
  try {
    const result=await post("/mobile/send",{cookie:name+"="+handle},{
      account,thread,id,prompt,historyGeneration,expectedLast:last,provider:"managed",runtime:"text",skill:"chat",save:true,
    });
    // Drain the native stream, never relay provider output or cookies across RPC.
    await result.arrayBuffer();
    ledger.requireOpen(account);
    return receipt() ?? {status:[402,409,429].includes(result.status)?result.status:503};
  } finally {
    db.prepare("DELETE FROM mobile_sessions WHERE handle=? AND owner=?").run(createHash("sha256").update(handle).digest("hex"),account);
  }
}
