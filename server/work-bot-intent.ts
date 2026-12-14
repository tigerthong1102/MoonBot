import { splitTranscriptAttachments } from "../shared/transcript-attachments.ts";

const normalize = (value: string) => value.toLowerCase().normalize("NFD").replace(/([a-z])\p{M}+/gu, "$1").replace(/đ/g, "d").normalize("NFC");
export const topicKey = (value: string) => normalize(value).replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

const pastReport = /\b(?:hom qua|(?:tuan|thang|quy|nam) (?:truoc|vua qua)|da qua|yesterday|last (?:week|month|quarter|year)|previous (?:week|month|quarter|year))\b/u;
const retrieval = /\b(?:xem|tim|doc|mo|tom tat|phan tich|gui lai|cho toi biet|show|find|read|look up|review|summari[sz]e)\b/u;
const organization = /\b(?:phong ban|bo phan|thanh lap|lap phong|tao phong|mo phong|xay dung phong|co cau (?:cong ty|to chuc)|so do to chuc|doi ngu|departments?|org chart|staffing|organi[sz]ational structure|set up (?:a |the )?(?:company|team)|build (?:a |the )?team)\b/u;
const botSetup = /\b(?:tao|them|lap|cau hinh|doi ten|xoa|dung|create|configure|add|set up|hire|remove|rename)\b.{0,44}\b(?:bots?|agents?|assistants?|tro ly|nhan vien|chuyen vien|teams?|nhom)\b/u;
const cancellation = /\b(?:do not|dont|never|stop|cancel|pause|no need|no more|(?:dung|khong|ko|k) (?:theo doi|gui|bao|tao|can|muon|lap|giam sat)|ngung|huy|thoi khong)\b/u;
const skip = /\b(?:without (?:a |creating )?(?:new |a )?bot|just (?:answer|this once)|one off|once only|this time only|answer (?:here|directly)|hom nay thoi|chi hom nay|just today|only today|today only|chi lan nay|mot lan thoi|tra loi (?:o day|truc tiep)|khoi tao bot)\b/u;
const question = /\b(?:what (?:is|are|does|was)|whats|should (?:i|we)|which|why|how (?:much|many|often|is|was|are|do i|can i|to|does)|bao nhieu|nhu the nao|la gi|lam sao|co nen|khi nao)\b/u;
const information = /\b(?:explain|translate|rewrite|proofread|summarize this|example of|cach (?:de |thuc hien )?(?:theo doi|kiem tra|gui|lam)|huong dan|giai thich|dich (?:cau|doan|sang|giup)|viet lai|vi du)\b/u;
const ongoing = /\b(?:theo doi|giam sat|canh bao|bao (?:toi|minh|cho toi|cho minh) (?:khi|neu)|phu trach|truc (?:page|fanpage|tong dai)|monitor|keep (?:an eye on|track of|watch)|watch for|alert me|(?:notify|tell|let) me (?:know )?(?:if|when|whenever)|take (?:ownership|charge) of|manage (?:our|my)|track (?:our|my))\b/u;
const cadence = /\b(?:(?:moi|hang) (?:ngay|sang|toi|tuan|thang|quy|nam|gio|thu|khi|lan|cuoi)|dinh ky|lien tuc|tu nay|thuong xuyen|daily|weekly|monthly|quarterly|nightly|regularly|ongoing|recurring|from now on|every|each|whenever|on (?:mon|tues|wednes|thurs|fri|satur|sun)days)\b/u;
const action = /\b(?:kiem tra|tong hop|tom tat|cap nhat|gui|lap|lam|bao|ra soat|quet|doi soat|chuan bi|quan ly|kiem ke|phan tich|xu ly|soan|viet|kiem soat|send|check|track|review|follow|report|update|compile|prepare|publish|write|summari[sz]e|audit|run|reconcile|scan|manage|watch|handle|notify)\b/u;
const otherLanguages = /毎[日週月朝晩年]|每[天日周週月年晚晨]|监控|監控|跟踪|追蹤|매일|매주|매월|يومي[ً]?ا|كل (?:يوم|اسبوع)|ежедневно|каждую|каждый|هر روز|ทุกวัน|हर दिन|\b(?:diariamente|semanalmente|quotidiennement|chaque|taglich|wochentlich|jeden|ogni|setiap|codziennie|her gun|takip et)\b/u;

const lead = /^(?:(?:please|giup toi|toi can|hay) )?(?:theo doi|giam sat|cap nhat|monitor|track|watch|follow) /u;
const frequency = / (?:daily|weekly|monthly|quarterly|each (?:day|week|month)|every (?:day|week|month)|(?:moi|hang) (?:ngay|sang|tuan|thang|quy))$/u;

export function alreadyCovered(text: string, topics: readonly string[]): boolean {
  if (!topics.length) return false;
  const subject = (value: string) => topicKey(value).replace(lead, "").replace(frequency, "");
  const key = subject(text);
  return Boolean(key) && topics.some(topic => subject(topic) === key);
}

export function maySuggestWorkBot(text: string): boolean {
  const display = text.includes("<attached-") ? splitTranscriptAttachments(text).display : text;
  if (!display.trim() || display.length > 6000) return false;
  const prose = display.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|"[^"\n]*"|“[^”]*”|‘[^’]*’|(?:^|\s)'[^'\n]+'/gu, " ");
  const request = normalize(prose.replace(/['’]/gu, "")).replace(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim();
  if (/^(?:dich|translate|rewrite|explain|viet lai|remind me|nhac toi|nhac minh)\b/u.test(request)) return false;
  if (question.test(request) || information.test(request)) return false;
  if (pastReport.test(request) && retrieval.test(request) && !cadence.test(request)) return false;
  if (organization.test(request) || botSetup.test(request) || cancellation.test(request) || skip.test(request)) return false;
  return ongoing.test(request) || (cadence.test(request) && action.test(request)) || otherLanguages.test(request);
}
