// Check only complete integer equalities on a line or in a table cell. Do not
// guess decimal separators, units, discounts, ratios or operator grouping.
function discrepancy(cell) {
  const text = cell.trim().replace(/^[\p{L}\p{M} ]{1,32}= */u, "").replaceAll("−", "-").replaceAll("×", "*");
  if (text.length > 120 || !/^-?\d{1,12}(?: *[+*-] *\d{1,12}){1,10} *= *-?\d{1,15}$/u.test(text)) return;
  const [expression, result] = text.replaceAll(" ", "").split("=");
  let total = 0;
  for (const product of expression.match(/[+-]?\d+(?:\*\d+)*/gu)) {
    const term = product.split("*").reduce((value, factor) => value * Number(factor), 1);
    if (!Number.isSafeInteger(term) || !Number.isSafeInteger(total + term)) return;
    total += term;
  }
  if (total !== Number(result)) return { expression, reported: Number(result), calculated: total };
}

export function recheckHandoffs(handoffs) {
  const checks = [];
  for (const [index, {answer}] of handoffs.entries()) {
    if (typeof answer !== "string") continue;
    for (const cell of answer.split(/[|\n]/u)) {
      const issue = discrepancy(cell);
      if (issue) checks.push({step: index + 2, ...issue});
      if (checks.length === 4) return checks;
    }
  }
  return checks;
}
