import { invalidConclusion } from "../apps/ai-pilot/commercial/ken-conclusion.mjs";

export class UnverifiedDecision extends Error {}

type ClosingBalance = { jobs: string[]; cover: string | null; cash: number; cashAboveFloor: number };

function financialSubject(phrase: string) {
  const subject = phrase
    .replace(/^(?:paying|receiving|collecting|losing|cutting|reducing|including|counting) /u, "")
    .replace(/^(?:(?:the|a|an|our|any|this|that|extra|expected|new|additional|customer|buyer|supplier) )+/u, "")
    .replace(/^(?:(?:[a-z]{3}|\p{Sc}) ?)?\d+(?:[.,]\d+)*(?: ?(?:[a-z]{3}|\p{Sc})\b)? /u, "");
  const noun = /^(?:(?:insurance|production|delivery|shipping|operating|financing|payroll|supplier|material|storage|bank|transaction|fixed|variable|advance|payment|deposit|credit) )*(?:advance|deposit|payments?|receipts?|sales|loans?|fees?|costs?|expenses?|funding|payroll|cover|coverage|premiums?|protection|financing|refunds?|revenue|income|tax|taxes|discounts?|orders?|investment|cash|insurance|reserves?|credit|debt|profits?|invoices?)\b/u.exec(subject);
  return noun ? subject.slice(noun[0].length).trimStart() : undefined;
}

function cashScenario(qualifier: string) {
  if (/^,? (?:only )?(?:if|unless|assuming|provided|nếu|giả sử|khi) /u.test(qualifier)) return true;
  const omitted = /^,? without (.+)$/u.exec(qualifier);
  if (omitted) {
    const rest = financialSubject(omitted[1]!);
    return rest !== undefined && /^(?:$|[,;.!?]|(?:of|from|for|on|due|until|in|to|worth|at|by|and|or|but)\b)/u.test(rest);
  }
  const scenario = /^,? should (.+)$/u.exec(qualifier)?.[1];
  if (!scenario) return false;
  const asking = scenario.includes("?");
  const [condition, question] = scenario.split(/, (?:but |and )?/u, 2);
  const followUp = /^(?:what|which|when|where|why|who|how|is|are|do|does|did|will|would|can|could|should|may|might|must|has|have)\b/u;
  if (!condition || asking && (qualifier.startsWith(",") || !question || !followUp.test(question))) return false;
  const predicate = financialSubject(condition);
  if (predicate !== undefined) {
    return !asking || /^(?:rise|fall|increase|decrease|drop|grow|be delayed|be withheld)\b/u.test(predicate);
  }
  if (/^(?:the |our )?(?:buyer|customer|client|vendor|supplier|bank) (?:lose|receive|pay|miss|incur|withhold|delay|cancel|withdraw|reject) /u.test(condition)) return true;
  return asking ? /^(?:we|they) (?:lose|incur|receive) /u.test(condition) :
    /^(?:we|they) (?:lose|receive|pay|miss|incur|withhold|delay|cancel|withdraw|reject) /u.test(condition);
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\*{1,2}|__|\x60/gu, "").replace(/[ \t]+/gu, " ").trim();
}

const symbols: Record<string, string> = { "€": "eur", "$": "usd", "£": "gbp", "¥": "jpy", "₫": "vnd" };

function wholeAmount(raw: string) {
  const value = raw.replace("−", "-");
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.00?)?$/u.test(value)) return Number(value.replaceAll(",", ""));
  if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,00?)?$/u.test(value)) return Number(value.replaceAll(".", "").replace(",", "."));
  if (/^[+-]?\d+(?:[.,]00?)?$/u.test(value)) return Number(value.replace(",", "."));
  return undefined;
}

function indexBalances(table: readonly ClosingBalance[]) {
  const rows = new Map<string, ClosingBalance | null>();
  for (const row of table) {
    const name = [...row.jobs, row.cover].filter(Boolean).join("+").toLowerCase();
    if (name) rows.set(name, rows.has(name) ? null : row);
  }
  return rows;
}

type CashBasis = "ledger" | "scenario";

// Inherit a comparison only if the entire introduction is a neutral transition.
// Unclassified wording may cite actual figures, so it must still be checked.
const transition = /^(?:while|whereas|and|but|yet|or|versus|vs\.?|then|next|afterwards?|after that|subsequently|meanwhile|consequently|therefore|thus|hence|so|in turn|as a result|by (?:contrast|comparison)|compared (?:with|to) (?:that|this)|và|nhưng|còn|trong khi|sau đó|tiếp (?:đó|theo)|rồi|khi đó|vì vậy|do đó|kế tiếp|đồng thời)(?:[ ,:]+|$)/u;
const sameScenario = /^(?:(?:in|under|with) (?:that|this|these|those|the same) (?:case|scenario|assumptions?|conditions?)|(?:trong|theo|với) (?:trường hợp|giả định|kịch bản|điều kiện) (?:này|đó|trên))[,:]?$/u;

function stripTransitions(text: string) {
  let rest = text;
  for (let link; (link = transition.exec(rest));) rest = rest.slice(link[0].length);
  return rest;
}

function clauseBasis(introduction: string, prior: CashBasis, first: boolean): CashBasis {
  const lead = introduction.trim().replace(/^[,:\s]+/u, "");
  const clause = stripTransitions(lead);
  if (!clause || sameScenario.test(clause)) return prior;
  if ((first || clause !== lead) && /^(?:if|unless|assuming|provided|should|nếu|giả sử|khi) /u.test(clause)) {
    const consequent = clause.split(/, +/u).slice(1);
    return consequent.some(part => citesPostedBalance(stripTransitions(part))) ? "ledger" : "scenario";
  }
  return "ledger";
}

const postedSource = /^(?:(?:according to|per|as (?:recorded|reported|shown) (?:in|on|by)|based on|in|on|from|under) (?:(?:the|our|current|actual|latest|existing|reconciled|audited|accounting|bank|today's|today’s) )*(?:ledger|books|records?|statements?|accounts?|balances?|figures|finance|reconciled cash)\b|(?:theo|trên) (?:sổ|sao kê|số liệu thực tế)(?=[ ,.!?]|$))/u;

function citesPostedBalance(text: string) {
  return postedSource.test(text.replace(/^[\s,:(]+/u, ""));
}

function balanceSubject(prefix: string, rows: ReturnType<typeof indexBalances>, pick?: ClosingBalance) {
  const inset = /(?:, | \()([^,()]+)[,)]$/u.exec(prefix);
  const attributed = inset && citesPostedBalance(inset[1]!);
  const phrase = attributed ? prefix.slice(0, inset.index) : prefix;
  const subject = /(?:^|[^\p{L}\p{N}_+])(this plan|the plan|phương án này|[a-z][a-z0-9_]{0,11}(?:(?: *\+ *| with | với )[a-z][a-z0-9_]{0,11})*)(?: (currently|actually|now|hiện tại))?$/u.exec(phrase);
  const name = subject?.[1]?.replace(/ *\+ *| with | với /gu, "+") ?? "";
  const selected = ["it", "this plan", "the plan", "phương án này"].includes(name);
  return {
    row: rows.has(name) ? rows.get(name) ?? undefined : selected ? pick : undefined,
    introduction: subject ? phrase.slice(0, subject.index) : phrase,
    current: Boolean(attributed || subject?.[2]),
  };
}

function contradictsCash(text: string, currency: string, rows: ReturnType<typeof indexBalances>, pick?: ClosingBalance) {
  const wrongUnit = (value?: string) => value && value !== currency && symbols[value] !== currency;
  const balance = /(?:^| )(?:will leave|leaves|còn(?: lại)?|(and|but|và|nhưng)(?: (?:will leave|leaves|còn(?: lại)?))?) (?:(?:only|exactly|just|about|roughly|approximately|chỉ|khoảng) )?(?:([\p{L}\p{Sc}]+) ?)?([+−-]?\d+(?:[.,]\d+)*)(?: ?([\p{L}\p{Sc}]+))?? (free(?: cash)?|in free cash|above (?:the )?(?:floor|minimum)|khả dụng|trên mức (?:tối thiểu|sàn))(?!\p{L})/gu;
  const sentences = normalize(text).replace(/([;!?。\n]+|\.(?=\s|$))/gu, "$1\n");
  for (const sentence of sentences.split("\n")) {
    let basis: CashBasis = "ledger";
    let row: ClosingBalance | undefined;
    let end = 0;
    for (const claim of sentence.matchAll(balance)) {
      const first = end === 0;
      const prefix = sentence.slice(end, claim.index).trim();
      end = claim.index + claim[0].length;
      if (claim[1]) {
        if (prefix && prefix !== ",") row = undefined;
      } else {
        const subject = balanceSubject(prefix, rows, pick);
        row = subject.row;
        basis = subject.current ? "ledger" : clauseBasis(subject.introduction, basis, first);
      }
      const tail = sentence.slice(end);
      if (citesPostedBalance(tail)) basis = "ledger";
      if (!row || basis === "scenario") continue;
      if (wrongUnit(claim[2]) || wrongUnit(claim[4])) return true;
      const qualifier = tail
        .replace(/^ (?:above (?:the )?(?:floor|minimum)|trên mức (?:tối thiểu|sàn))(?=[ ,]|$)/u, "")
        .replace(/^ after (?:costs|payroll|fees|tax|taxes|expenses|payment)(?=[ ,]|$)/u, "");
      if (cashScenario(qualifier)) continue;
      const headroom = /^(?:above|trên)/u.test(claim[5]!) ||
        /^ (?:above (?:the )?(?:floor|minimum)|trên mức (?:tối thiểu|sàn))(?!\p{L})/u.test(tail);
      if (wholeAmount(claim[3]!) !== (headroom ? row.cashAboveFloor : row.cash)) return true;
    }
  }
  return false;
}

export function checkDecisionEvidence(raw: unknown, unit: string, table: readonly ClosingBalance[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const record = raw as Record<string, unknown>;
  const pick = typeof record.pick === "number" ? table[record.pick] : undefined;
  const rows = indexBalances(table);
  const currency = normalize(unit);
  for (const key of ["basis", "next", "reverse"]) {
    const value = record[key];
    const parts = Array.isArray(value) ? value : [value];
    if (parts.length > 8) throw new UnverifiedDecision("Unverified decision");
    for (const part of parts) {
      if (typeof part !== "string") continue;
      const text = part.trim();
      if (text.length > 2048) throw new UnverifiedDecision("Unverified decision");
      const flat = text.replace(/[\t\r\n\u2028\u2029]+/gu, " ");
      for (const reading of flat === text ? [text] : [text, flat]) {
        if (invalidConclusion(reading) || contradictsCash(reading, currency, rows, pick))
          throw new UnverifiedDecision("Unverified decision");
      }
    }
  }
}
