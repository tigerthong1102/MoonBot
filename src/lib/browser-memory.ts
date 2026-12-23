// A local review, never an automatic rewrite. Only consider single-line entries.
// Repetition across sections, indentation and code samples may be intentional.
export function memoryReview(text: string, today = new Date()) {
  const date = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
  const lines = text.split("\n");
  const seen = new Set<string>();
  const suggestions: Array<{index:number; line:string; expired:boolean}> = [];
  let fence = "";
  for (const [index,line] of lines.entries()) {
    const start = line.trimStart().match(/^(`{3,}|~{3,})/)?.[0];
    if (fence) {
      if (start?.startsWith(fence) && start === line.trim()) fence = "";
      continue;
    }
    if (start) { fence = start; seen.clear(); continue; }
    if (/^\s*#/.test(line)) { seen.clear(); continue; }
    if (!line.trim() || /^\s|^>|^\||^\d+[.)] |^[-*] \[[ xX]\]/.test(line) || /^\s+\S/.test(lines[index+1] ?? "")) continue;
    const until = /^- \d{4}-\d\d-\d\d · .+ · until (\d{4}-\d\d-\d\d)$/.exec(line)?.[1];
    const expired = !!until && until < date && !Number.isNaN(Date.parse(until)) && new Date(until).toISOString().startsWith(until);
    if (expired || seen.has(line)) suggestions.push({index,line,expired});
    seen.add(line);
  }
  return suggestions;
}
