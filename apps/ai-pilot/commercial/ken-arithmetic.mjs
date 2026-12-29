const metric = /^(?:\p{L}[\p{L}\p{M}\d]{0,15}(?: *\+ *\p{L}[\p{L}\p{M}\d]{0,15}){1,5}[:：] *)?[\p{L}\p{M}](?:[\p{L}\p{M}\p{N} ]|\+(?= *\p{L})){0,47}= */u;

const currencies = new Set([...Intl.supportedValuesOf("currency"), "USDT", "USDC"]);

// Preserve explicit ISO codes. Infer a lowercase unit only at a metric
// boundary or immediately before a reporting period. A product description
// can otherwise contain ordinary words that happen to be currency codes.
const ambiguousWords = new Set(["ALL", "TOP", "TRY", "CUP", "PEN", "COP", "GEL", "MAD", "BOB"]);
function labelUnits(label) {
  const units = new Set();
  const name = label.replace(/ *= *$/u, "");
  for (const match of name.matchAll(/\b[A-Za-z]{3,4}\b/gu)) {
    const token = match[0];
    const code = token.toUpperCase();
    if (!currencies.has(code)) continue;
    const tail = name.slice(match.index + token.length);
    const slot = !match.index || !tail || /^ (?:Q[1-4]|H[12]|M\d{1,2}|(?:FY)?\d{4})$/iu.test(tail);
    if (token === code || (slot && !ambiguousWords.has(code))) units.add(code);
  }
  return units;
}

function amounts(raw, label) {
  if (raw.length > 200) return;
  let text = raw.replaceAll("−", "-").replaceAll("×", "*");
  const units = labelUnits(label);
  if (units.size > 1) return;
  // Only compare like amounts. Keep conversions and scale factors out.
  if (/[a-z\p{Sc}]/iu.test(text)) {
    text = text.replace(/\p{Sc}|(?<!\p{L})[a-z]{3,4}(?!\p{L})/giu, token => {
      const code = token.toUpperCase();
      if (!currencies.has(code) && !/\p{Sc}/u.test(token)) return token;
      units.add(code);
      return " ";
    }).trim();
    if (units.size !== 1) return;
  }
  return { text, unit: units.values().next().value };
}

function calculation(cell) {
  const line = cell.trim().replace(/[.。]$/u, "");
  const label = metric.exec(line)?.[0] ?? "";
  const body = line.slice(label.length);
  if (!body.includes("=")) return;
  const parsed = amounts(body, label);
  return parsed && compute(parsed.text);
}

function compute(text) {
  if (text.length > 120 || !/^-?\d{1,12}(?: *[+*-] *\d{1,12}%?){1,10} *= *-?\d{1,15}$/u.test(text)) return;
  const [expression, result] = text.replaceAll(" ", "").split("=");
  if (expression.includes("%*")) return;
  let total = 0;
  for (const product of expression.match(/[+-]?\d+(?:\*\d+)*%?/gu)) {
    const percent = product.endsWith("%");
    if (percent && !product.includes("*")) return;
    const value = (percent ? product.slice(0,-1) : product).split("*").reduce((n, factor) => n * Number(factor), 1);
    if (!Number.isSafeInteger(value) || (percent && value % 100)) return;
    const term = percent ? value / 100 : value;
    if (!Number.isSafeInteger(term) || !Number.isSafeInteger(total + term)) return;
    total += term;
  }
  return { expression, reported: Number(result), calculated: total };
}

export function recheckHandoffs(handoffs) {
  const first = [], more = [];
  const limit = Math.max(5, Math.min(9, handoffs.length));
  for (const [index, {answer, step}] of handoffs.entries()) {
    if (typeof answer !== "string") continue;
    let flagged = false;
    for (const cell of answer.split(/[|\n]/u)) {
      const issue = calculation(cell);
      if (!issue || issue.reported === issue.calculated) continue;
      (flagged ? more : first).push({step: step ?? index + 2, ...issue});
      flagged = true;
      if (first.length + more.length >= limit) break;
    }
    if (first.length === limit) break;
  }
  return [...first, ...more].slice(0, limit).sort((a, b) => a.step - b.step);
}

// Broad handoff hints can compare different metrics. Block a final answer
// only for bad arithmetic or an unambiguous headline and its own calculation.
export function inconsistentConclusion(answer) {
  const plain = answer.trim().normalize("NFC").replaceAll("−", "-").replace(/(\*\*|__)(.+?)\1/gu, "$2");
  // Scheduled fields are single-line prose. Isolate complete equations
  // without breaking decimal amounts or removing quote attribution.
  const cells = plain.replace(/(?:[;；。!?！？]|(?<!\d)[.,]|[.,](?!\d))(?=\s|$)/gu, "\n");
  if (recheckHandoffs([{ answer: cells }]).length) return true;
  const [first, second, ...rest] = cells.split(/\r?\n/u).map(line => line.trim().replace(/[.。]$/u, "")).filter(Boolean);
  const title = /^([\p{L}\p{M}][\p{L}\p{M}\p{N} ]{0,47})= *([^=]{1,36})$/u.exec(first);
  if (!title || !second) return false;
  const label = title[1].trim();
  const matches = line => line.includes("=") && line.slice(0, line.indexOf("=")).trim() === label;
  if (!matches(second) || rest.some(matches)) return false;
  const headline = amounts(title[2].trim(), label);
  const equation = amounts(second.slice(second.indexOf("=") + 1).trim(), label);
  if (!headline || !equation || headline.unit !== equation.unit || !/^-?\d{1,15}$/u.test(headline.text)) return false;
  const check = compute(equation.text);
  return !!check && (check.reported !== check.calculated || Number(headline.text) !== check.calculated);
}

function tableFigures(answer) {
  const cells = line => line.trim().replace(/^\||\|$/gu, "").split("|").map(s => s.trim());
  const label = s => /^[\p{L}\p{M}\p{N} .+%()/-]{1,48}$/u.test(s);
  const figures = new Map();
  const lines = answer.split(/\r?\n/u);
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].includes("|") || !lines[i].includes("---")) continue;
    const rule = cells(lines[i]);
    if (rule.length < 2 || !rule.every(s => /^:?-{3,}:?$/u.test(s))) continue;
    const headers = cells(lines[i - 1]);
    if (headers.length !== rule.length || !headers.every(label) || new Set(headers).size !== headers.length) continue;
    while (lines[i + 1]?.includes("|")) {
      const values = cells(lines[++i]);
      if (values.length !== headers.length || !label(values[0])) continue;
      for (let col = 1; col < values.length; col++) {
        const key = JSON.stringify([headers[0], values[0], headers[col]]);
        const value = values[col].replace("−", "-");
        figures.set(key, figures.has(key) || !/^-?\d{1,15}$/u.test(value) ? undefined : Number(value));
      }
    }
  }
  return figures;
}

export function tableDifferences(handoffs, corrections = []) {
  const since = corrections.reduce((step, c) => Math.max(step, c.beforeStep), 2);
  const seen = new Map(), hints = [];
  for (const [index, report] of handoffs.entries()) {
    const step = report.step ?? index + 2;
    if (step < since || typeof report.answer !== "string") continue;
    for (const [key, value] of tableFigures(report.answer)) {
      if (value === undefined) continue;
      const prior = seen.get(key);
      if (!prior) seen.set(key, {step, value});
      else if (prior.value !== value) {
        const [, row, column] = JSON.parse(key);
        hints.push({steps:[prior.step, step], row, column});
        if (hints.length === 3) return hints;
      }
    }
  }
  return hints;
}

export function verifyHeadlines(handoffs) {
  return handoffs.flatMap(({ answer, step }, index) => {
    if (typeof answer !== "string") return [];
    const [line, ...rest] = answer.trim().replaceAll("−", "-").split(/\r?\n/u);
    const title = /^[\p{L}\p{M}][\p{L}\p{M} ]{0,47}=\s*(-?\d{1,15})[.。]?$/u.exec(line);
    if (!title) return [];
    let equations = 0;
    for (const row of rest) {
      const end = /=\s*(?:\*\*(-?\d{1,15})\*\*|(-?\d{1,15}))[.。]?\s*\|?$/u.exec(row.trimEnd());
      if (!end) continue;
      if (Number(end[1] ?? end[2]) === Number(title[1])) return [];
      equations++;
    }
    return equations ? [step ?? index + 2] : [];
  });
}
