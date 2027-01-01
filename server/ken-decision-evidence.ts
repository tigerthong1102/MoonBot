import { invalidConclusion } from "../apps/ai-pilot/commercial/ken-conclusion.mjs";

export class UnverifiedDecision extends Error {}

type ClosingBalance = { jobs: string[]; cover: string | null; cash: number; cashAboveFloor: number };

// Consume a financial subject once. In a contingency the predicate must
// belong to this subject. Its time, amount and other complements are free.
function financialSubject(phrase: string) {
  const subject = phrase
    .replace(/^(?:paying|receiving|collecting|losing|cutting|reducing|including|counting) /u, "")
    .replace(/^(?:(?:the|a|an|our|any|this|that|extra|expected|new|additional|customer|buyer|supplier) )+/u, "")
    .replace(/^(?:(?:[a-z]{3}|\p{Sc}) ?)?\d+(?:[.,]\d+)*(?: ?(?:[a-z]{3}|\p{Sc})\b)? /u, "");
  const noun = /^(?:(?:insurance|production|delivery|shipping|operating|financing|payroll|supplier|material|storage|bank|transaction|fixed|variable) )*(?:advance|deposit|payments?|receipts?|sales|loans?|fees?|costs?|expenses?|funding|payroll|cover|protection|financing|refunds?|revenue|income|tax|taxes|discounts?|orders?|investment|cash|insurance|reserves?|credit|debt|profits?|invoices?)\b/u.exec(subject);
  return noun ? subject.slice(noun[0].length).trimStart() : undefined;
}

function cashScenario(qualifier: string) {
  if (/^,? (?:only )?(?:if|unless|assuming|provided|nếu|giả sử|khi) /u.test(qualifier)) return true;
  const omitted = /^,? without (.+)$/u.exec(qualifier);
  if (omitted) {
    const rest = financialSubject(omitted[1]!);
    // Require a financial noun phrase. A financial word can also modify a
    // non-financial noun, as in "without advance notice".
    return rest !== undefined && /^(?:$|[,;.!?]|(?:of|from|for|on|due|until|in|to|worth|at|by|and|or|but)\b)/u.test(rest);
  }
  const scenario = /^,? should (.+)$/u.exec(qualifier)?.[1];
  if (!scenario) return false;
  // Inverted conditions attach to the amount. A request for advice cannot
  // turn a reported balance into a hypothetical, even with a second question.
  const asking = scenario.includes("?");
  const [condition, question] = scenario.split(/, (?:but |and )?/u, 2);
  // Alternatives ("or wait?") are part of the first question, not a
  // separate question about the consequences of a contingency.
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

// Books use whole units. Handle grouped thousands and zero cents in either
// locale, never round a conflicting amount to the ledger value.
function wholeAmount(raw: string) {
  const value = raw.replace("−", "-");
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.00?)?$/u.test(value)) return Number(value.replaceAll(",", ""));
  if (/^[+-]?\d{1,3}(?:\.\d{3})+(?:,00?)?$/u.test(value)) return Number(value.replaceAll(".", "").replace(",", "."));
  if (/^[+-]?\d+(?:[.,]00?)?$/u.test(value)) return Number(value.replace(",", "."));
  return undefined;
}

// Use the full job/cover identity. A bare job is never a shorthand for
// the same job with insurance. Ambiguous labels cannot select a row.
function indexBalances(table: readonly ClosingBalance[]) {
  const rows = new Map<string, ClosingBalance | null>();
  for (const row of table) {
    const name = [...row.jobs, row.cover].filter(Boolean).join("+").toLowerCase();
    if (name) rows.set(name, rows.has(name) ? null : row);
  }
  return rows;
}

function subjectRow(prefix: string, initial: boolean, rows: ReturnType<typeof indexBalances>, pick?: ClosingBalance) {
  // Read backwards from the balance verb, independently of the introduction
  // or conjunction. Do not treat a leading condition as a posted amount.
  const subject = /(?:^|[^\p{L}\p{N}_+])(this plan|the plan|phương án này|[a-z][a-z0-9_]{0,11}(?:(?: *\+ *| with | với )[a-z][a-z0-9_]{0,11})*)$/u.exec(prefix);
  if (!subject) return;
  const lead = prefix.slice(0, subject.index).trim();
  if (initial && /^(?:if|unless|assuming|provided|should|nếu|giả sử|khi) /u.test(lead) && !/\botherwise\b/u.test(lead)) return;
  const name = subject[1]!.replace(/ *\+ *| with | với /gu, "+");
  if (rows.has(name)) return rows.get(name) ?? undefined;
  if (["it", "this plan", "the plan", "phương án này"].includes(name)) return pick;
}

function contradictsCash(text: string, currency: string, rows: ReturnType<typeof indexBalances>, pick?: ClosingBalance) {
  const wrongUnit = (value?: string) => value && value !== currency && symbols[value] !== currency;
  // Read every unit, amount and metric together. A conjunction can
  // introduce a second amount with or without repeating the balance verb.
  const balance = /(?:^| )(?:will leave|leaves|còn(?: lại)?|(and|but|và|nhưng)(?: (?:will leave|leaves|còn(?: lại)?))?) (?:(?:only|exactly|just|about|roughly|approximately|chỉ|khoảng) )?(?:([\p{L}\p{Sc}]+) ?)?([+−-]?\d+(?:[.,]\d+)*)(?: ?([\p{L}\p{Sc}]+))?? (free(?: cash)?|in free cash|above (?:the )?(?:floor|minimum)|khả dụng|trên mức (?:tối thiểu|sàn))(?!\p{L})/gu;
  const sentences = normalize(text).replace(/([;!?。\n]+|\.(?=\s|$))/gu, "$1\n");
  for (const sentence of sentences.split("\n")) {
    let row: ClosingBalance | undefined;
    let end = 0;
    for (const claim of sentence.matchAll(balance)) {
      const initial = end === 0;
      const prefix = sentence.slice(end, claim.index).trim();
      end = claim.index + claim[0].length;
      if (claim[1]) {
        // "EUR 70 free and EUR 40 above the floor" shares one subject.
        if (prefix && prefix !== ",") row = undefined;
      } else {
        row = subjectRow(prefix, initial, rows, pick);
      }
      if (!row) continue;
      if (wrongUnit(claim[2]) || wrongUnit(claim[4])) return true;
      const tail = sentence.slice(end);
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

// One evidence gate before either publication or format repair. A malformed
// sibling must never suppress a contradiction. This read can only deny.
// Only the strict decision schema can authorize a result.
export function checkDecisionEvidence(raw: unknown, unit: string, table: readonly ClosingBalance[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const record = raw as Record<string, unknown>;
  const pick = typeof record.pick === "number" ? table[record.pick] : undefined;
  const rows = indexBalances(table);
  const currency = normalize(unit);
  for (const key of ["basis", "next", "reverse"]) {
    const value = record[key];
    const parts = Array.isArray(value) ? value : [value];
    // Bound work even when a provider ignores the single-line output limit.
    if (parts.length > 8) throw new UnverifiedDecision("Unverified decision");
    for (const part of parts) {
      if (typeof part !== "string") continue;
      const text = part.trim();
      if (text.length > 2048) throw new UnverifiedDecision("Unverified decision");
      const flat = text.replace(/[\t\r\n\u2028\u2029]+/gu, " ");
      // A newline can start a claim or wrap an amount. Never store the repair.
      for (const reading of flat === text ? [text] : [text, flat]) {
        if (invalidConclusion(reading) || contradictsCash(reading, currency, rows, pick))
          throw new UnverifiedDecision("Unverified decision");
      }
    }
  }
}
