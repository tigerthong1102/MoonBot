// Only the current, direct user turn can request a billable search. Never
// derive a tool request from a skill, an assistant reply or a saved memory.
export function webIntent(text: string) {
  if (/^\/search(?:\s|$)/i.test(text)) return "command";
  if (/^(?:tìm|tìm kiếm|tra cứu|search|search the web|web search|look it up|browse the web)[\s.!?]*$/iu.test(text) ||
      /^(?:(?:hãy|thử|giúp tôi|bạn)\s+)*(?:tìm(?: kiếm)?|tra(?: cứu)?|kiểm tra)\s+(?:(?:giúp (?:tôi|mình)|thông tin)\s+)?(?:trên\s+)?(?:mạng|web|internet|google)(?:[\s,:.!?]|$)/iu.test(text) ||
      /^(?:please\s+)?(?:search (?:the )?(?:web|internet|online)|web search|look (?:this |it )?up online|browse the web)(?:[\s,:.!?]|$)/i.test(text))
    return "request";
  return "";
}
