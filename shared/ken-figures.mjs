const operand = String.raw`[\u061c\u200e\u200f]*(?:[+−-]?\(+)?[+−-]?\p{Nd}(?:[.,٫٬\u00a0\u202f]?\p{Nd})*(?:[ \t\u00a0\u202f]*[%٪])?[\u061c\u200e\u200f]*\)*`;
const operator = String.raw`[ \t\u00a0\u202f]*[×÷+−=<>≤≥≠*/-][ \t\u00a0\u202f]*`;
const connector = new RegExp(operator, "uy");
const expression = new RegExp(String.raw`(?<![^\s\p{Z}\p{Pi}\x5b\x7b“‘"'\u2066-\u2068])${operand}(?:${operator}${operand})+(?!(?<=\p{Nd})[.,\u00a0\u202f]\p{Nd})(?![^\s\p{Z}\p{Pf}\x5d\x7d.,?!:;…。，、！？؟،؛"'’”\u2069])`, "gu");
const operators = /(?<=[\p{Nd}%٪)])[\u061c\u200e\u200f]*([ \t\u00a0\u202f]*)([×÷+−=<>≤≥≠*/-])([ \t\u00a0\u202f]*)/gu;

function* calculations(text) {
  for (const { 0: match, index } of text.matchAll(expression)) {
    let depth = 0;
    let start = 0;
    for (let i = 0; i < match.length; i++) {
      if (match[i] === "(") depth++;
      if (match[i] !== ")") continue;
      if (depth > 0) depth--;
      else {
        let followsCalculation = false;
        for (const part of match.slice(start, i).matchAll(expression)) {
          followsCalculation = true;
          yield { token: part[0], index: index + start + part.index };
        }
        connector.lastIndex = i + 1;
        const op = connector.exec(match);
        start = op && (followsCalculation || !"+−-".includes(op[0].trim())) ? connector.lastIndex : i + 1;
      }
    }
    if (!start) yield { token: match, index };
    else for (const part of match.slice(start).matchAll(expression)) {
      yield { token: part[0], index: index + start + part.index };
    }
  }
}

export function figureRuns(text) {
  const runs = [];
  let start = 0;
  for (const { token, index } of calculations(text)) {
    const ops = [...token.matchAll(operators)];
    if (!ops.length || (!token.includes("=") && ops.some(m => "-*/".includes(m[2])))) continue;
    const parts = [];
    let cursor = 0;
    for (const match of ops) {
      const end = match.index + match[0].length - match[3].length;
      parts.push(token.slice(cursor, end));
      cursor = end;
    }
    parts.push(token.slice(cursor));
    if (index > start) runs.push(text.slice(start, index));
    runs.push(parts);
    start = index + token.length;
  }
  if (start < text.length) runs.push(text.slice(start));
  return runs;
}
