// Only the current, direct user turn can request a billable search. Never
// derive a tool request from a skill, an assistant reply or a saved memory.
export function webIntent(text) {
  if (/^\/search(?:\s|$)/i.test(text)) return "command";
  if (/^(?:tìm|tìm kiếm|tra cứu|search|search the web|web search|look it up|browse the web)[\s.!?]*$/iu.test(text) ||
      /^(?:(?:hãy|thử|giúp tôi|bạn)\s+)*(?:tìm(?: kiếm)?|tra(?: cứu)?|kiểm tra)\s+(?:(?:giúp (?:tôi|mình)|thông tin)\s+)?(?:trên\s+)?(?:mạng|web|internet|google)(?:[\s,:.!?]|$)/iu.test(text) ||
      /^(?:please\s+)?(?:search (?:the )?(?:web|internet|online)|web search|look (?:this |it )?up online|browse the web)(?:[\s,:.!?]|$)/i.test(text))
    return "request";
  return "";
}

// Responses offsets are Unicode character positions, not JS code units.
// Preserve factual text and replace only a recognisable citation marker.
export function cite(part) {
  const text=part.text ?? "";
  const chars=Array.from(text);
  let out="",cursor=0;
  const citations=(part.annotations||[]).filter(a=>a.type==="url_citation")
    .map(a=>a.url_citation||a).sort((a,b)=>a.start_index-b.start_index);
  const trailing=new Set();
  for(const {url,start_index:start,end_index:end} of citations.slice(0,100)){
    let link;
    try {
      const u=new URL(url);
      if(!["https:","http:"].includes(u.protocol)||u.username||u.password||u.href.length>4096)continue;
      const href=u.href.replace(/[()\\[\]]/g,c=>"%"+c.charCodeAt(0).toString(16));
      link="["+u.hostname.replace(/^www\./,"")+"]("+href+")";
    } catch {continue;}
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<cursor||end<start||end>chars.length){
      trailing.add(link);
      continue;
    }
    const marker=chars.slice(start,end).join("");
    const embedded=/^\s*\(?\[[^\]\n]*\]\(https?:\/\/[^\n]+\)\)?\s*$|^\s*【[^】]*】\s*$|^\s*cite.*\s*$/u.test(marker);
    out+=chars.slice(cursor,embedded?start:end).join("")+" "+link;
    cursor=end;
  }
  return (out+chars.slice(cursor).join("")+(trailing.size?"\n\n"+[...trailing].join(" · "):"")).trim();
}

export function searchPayload(){
  return {tools:[{type:"web_search"}],tool_choice:"required"};
}
