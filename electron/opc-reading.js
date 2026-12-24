import { figureRuns } from "../shared/ken-figures.mjs";

export function reading(node, source) {
  const text = node("pre");
  text.dataset.kenText = "";
  function marker(value) {
    const hidden = node("i", value);
    hidden.hidden = true;
    return hidden;
  }
  function prose(line, value) {
    for (const run of figureRuns(value)) {
      if (typeof run === "string") {
        line.append(document.createTextNode(run));
        continue;
      }
      const isolate = node("bdi");
      isolate.setAttribute("dir", "ltr");
      const formula = node("bdo");
      formula.setAttribute("dir", "ltr");
      run.forEach((part, i) => {
        if (i) formula.append(node("wbr"));
        formula.append(document.createTextNode(part));
      });
      isolate.append(formula);
      line.append(isolate);
    }
  }
  function bold(value) {
    const heading = node("b");
    prose(heading, value);
    return heading;
  }
  function paragraph(value) {
    if (!value) return;
    const line = node("span");
    const [, indent, bullet, content] = /^(\s*)([-*•] )?([\s\S]*)$/u.exec(value);
    if (indent) line.append(marker(indent));
    if (bullet) {
      line.dataset.bullet = "";
      line.append(marker(bullet));
    }
    const emphasis = content.match(/^(?:([#]{1,4} )(.+)|(\*\*)([^*]+)\*\*)/u);
    const title = content.match(/^[^:\n：]{1,44}(?:[:：](?!\/)| — )/u)?.[0];
    if (emphasis) {
      line.append(marker(emphasis[1] || "**"),bold(emphasis[2] || emphasis[4]));
      if (emphasis[3]) line.append(marker("**"));
      prose(line, content.slice(emphasis[0].length));
    } else if (title && /\p{L}/u.test(title)) {
      line.append(bold(title));
      prose(line, content.slice(title.length));
    } else prose(line, content);
    text.append(line);
  }
  const lines = String(source).split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (i) text.append(marker("\n"));
    const count = tableLength(lines, i);
    if (count) {
      const scroll = node("span"), grid = node("span");
      grid.setAttribute("role","table");
      scroll.dataset.kenGrid = "";
      scroll.tabIndex = 0;
      for (let j = 0; j < count; j++) {
        if (j) grid.append(marker("\n"));
        const row = node("span"), raw = lines[i + j];
        row.setAttribute("role","row");
        if (j === 1 && cells(raw).every(s => /^:?-{3,}:?$/u.test(s.trim()))) {
          grid.append(marker(raw));
          continue;
        }
        const fields = raw.split("|");
        fields.forEach((s, k) => {
          if (k) row.append(marker("|"));
          if ((k === 0 || k === fields.length - 1) && !s.trim()) return row.append(marker(s));
          const cell = node("span",s);
          cell.setAttribute("role",j ? "cell" : "columnheader");
          row.append(cell);
        });
        grid.append(row);
      }
      scroll.append(grid);
      text.append(scroll);
      i += count - 1;
      continue;
    }
    if (/^\s*(?:[-*•]|\d+[.)])\s/u.test(lines[i])) {
      paragraph(lines[i]);
      continue;
    }
    let fragment = "";
    for (const char of lines[i]) {
      const end = fragment.at(-1);
      if (fragment.length >= 96 &&
          (("!?.".includes(end) && /\s/u.test(char)) || "。！？".includes(end))) {
        paragraph(fragment);
        fragment = "";
      }
      fragment += char;
    }
    paragraph(fragment);
  }
  return text;
}

function cells(line) {
  if (!line.includes("|")) return [];
  const parts = line.trim().replace(/^\||\|$/gu,"").split("|");
  return parts.length >= 2 && parts.length <= 12 && parts.every(s => s.length <= 96) ? parts : [];
}
function tableLength(lines, index) {
  const header = cells(lines[index]);
  if (!header.length || header.some(s => !s.trim())) return 0;
  let end = index + 1;
  while (end < lines.length && end - index <= 60 && cells(lines[end]).length === header.length) end++;
  return end - index >= 3 ? end - index : 0;
}
