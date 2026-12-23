type Line = {role:"user"|"bot";text:string;at:number};
type Conversation = {owner:string;title:string;label:string;messages:Line[]};
type MessageRow = {thread:string;data:string};
type RecordRow = {data:string};

export function readConversations(input:string):Conversation[]{
  const backup=JSON.parse(input);
  const tables=backup?.tables, owner=tables?.meta?.[0]?.owner;
  if(backup?.format!=="startupbot-workspace" || backup.version!==1 || typeof owner!=="string" || !owner ||
    !Array.isArray(tables.agents) || !Array.isArray(tables.messages)) throw Error("backup");
  const threads=new Map<string,Map<string,Line & {parentId?:string;kind:string}>>();
  for(const row of tables.messages as MessageRow[]){
    const message=JSON.parse(row.data);
    if(typeof row.thread!=="string" || typeof message.id!=="string") throw Error("message");
    if(!threads.has(row.thread)) threads.set(row.thread,new Map());
    threads.get(row.thread)!.set(message.id,message);
  }
  const chats:Conversation[]=[];
  for(const row of [...tables.agents,...(tables.rooms??[])] as RecordRow[]){
    const bot=JSON.parse(row.data);
    for(const task of bot.tasks){
      const history=threads.get(task.threadId);
      if(!history)continue;
      threads.delete(task.threadId);
      const messages:Line[]=[];
      let id=task.webLeaf??Array.from(history.keys()).at(-1);
      while(id){
        const m=history.get(id);
        if(!m) throw Error("branch");
        history.delete(id);
        if(m.kind==="text" && (m.role==="user"||m.role==="bot") && typeof m.text==="string"){
          messages.push({role:m.role,text:m.text,at:m.at});
        }
        id=m.parentId;
      }
      if(messages.length && typeof task.title==="string"){
        chats.push({owner,title:task.title,label:[bot.name,task.title].filter(Boolean).join(" · "),messages:messages.reverse()});
      }
    }
  }
  if(!chats.length)throw Error("empty");
  return chats;
}
