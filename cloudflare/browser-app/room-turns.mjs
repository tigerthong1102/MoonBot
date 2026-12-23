import { normalizeGroupDefaultResponder, roomResponders } from "../../server/room-responders.ts";
import { roomRoundPasses, roomTurnsPerMember, turnsPerMemberPatch, finalTurnBlock } from "../../server/room-round-turns.ts";
import { parseMentionPicks, resolveMentions } from "../../shared/room-mentions.ts";
import { imageInput } from "./routes.mjs";

export function configureRoom(room, changes) {
  const ids=room.memberIds, choice=changes?.defaultResponder;
  const normalized=normalizeGroupDefaultResponder(choice??room.defaultResponder,ids);
  if (choice!==undefined && (!choice || choice.kind!==normalized.kind ||
      (choice.kind==="member" && choice.botId!==normalized.botId) ||
      (choice.kind==="auto" && choice.fallbackBotId!==normalized.fallbackBotId))) return false;
  try { Object.assign(room,turnsPerMemberPatch(changes??{},room)); }
  catch { return false; }
  room.defaultResponder=normalized;
  return true;
}

function snapshot(g) {
  return JSON.stringify([g.memberIds,g.defaultResponder,roomTurnsPerMember(g)]);
}

export function planRoom(room,data,get,model,same) {
  const picked=parseMentionPicks(data.mentions);
  const peers=room.memberIds.map(get).filter(a=>a && !a.hidden);
  if (!peers.length || picked===null || picked?.some(id=>!peers.some(a=>a.id===id)))
    return {error:"Mention a bot in this group"};
  // Quoted document text must never expand the set of paid recipients.
  const line=typeof data.text==="string" ? data.text.split("<pasted-text ",1)[0].trim() : "";
  if (resolveMentions(line,peers,picked).ambiguous.length) return {error:"Choose a specific bot from the mention list"};
  const named=roomResponders(line,peers,{kind:"mentions"},picked);
  const bots=named.length ? named : picked?.length ? peers.filter(a=>picked.includes(a.id))
    : roomResponders(line,peers,room.defaultResponder);
  const turns=roomTurnsPerMember(room);
  const multiple=bots.length*turns>1;
  if ((multiple || data.webRoom!==undefined) && snapshot(room)!==JSON.stringify(data.webRoom))
    return {error:"Group settings changed. Refresh before sending.",status:409};
  if (line.startsWith("/") && bots.length!==1) return {error:"Mention one bot to use a skill"};
  const responders=bots.map(bot=>({bot,selection:model(bot)}));
  for (const {bot,selection} of responders) {
    if ((multiple || data.webMembers) && !same(data.webMembers?.[bot.id],selection))
      return {error:"A group model changed. Check your selection before sending.",status:409};
    if (data.webImage && !imageInput(selection.instanceId,selection.model))
      return {error:"Choose models that accept pictures for all responders"};
  }
  return {first:bots[0]??peers[0],responders,turns,unchanged(current) {
    return !!current && snapshot(current)===snapshot(room) && current.bulletin===room.bulletin &&
      responders.every(({bot,selection})=>{
        const now=get(bot.id);
        return now && !now.hidden && same(model(now),selection);
      });
  }};
}

// Sequential as on desktop. A later pass sees replies, never another bot's private prompt.
export async function answerRoom(plan,room,signal,valid,ask) {
  const replies=[];
  let spoken=new Set();
  for (const {bot,selection} of roomRoundPasses(plan.responders,plan.turns,next=>{spoken=next;})) {
    if (signal.aborted || !valid()) break;
    const instructions=(room.bulletin ? "\nGroup instructions: "+room.bulletin : "")+finalTurnBlock(spoken);
    const reply=await ask(bot,selection,instructions,replies).catch(()=>null);
    if (!reply) {
      if (!replies.length && !signal.aborted) return null;
      if (!signal.aborted) replies.push({role:"bot",kind:"text",text:"StartupBot · Group replies interrupted. Check model access and billing."});
      break;
    }
    replies.push(reply);
  }
  return replies;
}
