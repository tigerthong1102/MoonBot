// A metric can have a combination as its subject, e.g. "East + West: Balance =".
// Require a metric after the colon. Never search for equations inside prose.
const metric = /^(?:\p{L}[\p{L}\p{M}\d]{0,15}(?: *\+ *\p{L}[\p{L}\p{M}\d]{0,15}){1,5}[:：] *)?[\p{L}\p{M}][\p{L}\p{M} +]{0,47}= */u;

// Check only complete integer equalities on a line or in a table cell. Do not
// guess decimal separators, units, discounts, ratios or operator grouping.
function discrepancy(cell) {
  const text = cell.trim().replace(/[.。]$/u, "").replace(metric, "").replaceAll("−", "-").replaceAll("×", "*");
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
  if (total !== Number(result)) return { expression, reported: Number(result), calculated: total };
}

export function recheckHandoffs(handoffs) {
  const first = [], more = [];
  const limit = Math.max(5, Math.min(9, handoffs.length));
  for (const [index, {answer, step}] of handoffs.entries()) {
    if (typeof answer !== "string") continue;
    let flagged = false;
    for (const cell of answer.split(/[|\n]/u)) {
      const issue = discrepancy(cell);
      if (!issue) continue;
      (flagged ? more : first).push({step: step ?? index + 2, ...issue});
      flagged = true;
      if (first.length + more.length >= limit) break;
    }
    if (first.length === limit) break;
  }
  return [...first, ...more].slice(0, limit).sort((a, b) => a.step - b.step);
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

// Identical headers may refer to different scenarios, so a mismatch is only a hint.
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

// An unmatched opening figure is a prompt to verify, never proof of an error.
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
