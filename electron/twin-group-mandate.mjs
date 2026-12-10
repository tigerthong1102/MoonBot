export function validGroupMandate(value) {
  return value && typeof value === "object" && Object.keys(value).length === 4 &&
    typeof value.name === "string" && value.name.trim() === value.name && value.name.length > 0 && value.name.length <= 80 &&
    typeof value.instructions === "string" && value.instructions.trim() === value.instructions && value.instructions.length > 0 && value.instructions.length <= 1200 &&
    ["none", "recent", "summary"].includes(value.context) && ["automatic", "each-step"].includes(value.approval);
}

export function validGroupContext(entries, mode, source) {
  if (!Array.isArray(entries) || entries.length > 12 || (mode === "none" && entries.length)) return false;
  let previous = 0, length = 0;
  for (const entry of entries) {
    if (!entry || !Number.isSafeInteger(entry.seq) || entry.seq <= previous || entry.seq >= source ||
        typeof entry.text !== "string" || !entry.text.trim() || (length += entry.text.length) > 4800) return false;
    previous = entry.seq;
  }
  return true;
}

// An extractive summary is built on the desktop before provider dispatch.
export function groupContextForProvider(entries, mode) {
  if (mode !== "summary") return entries;
  const points = [];
  const seen = new Set();
  for (const entry of [...entries].reverse()) {
    const first = entry.text.match(/^\s*(.+?(?:[.!?。！？](?:\s|$)|\n|$))/su)?.[1]?.trim();
    if (!first || seen.has(first.toLowerCase())) continue;
    seen.add(first.toLowerCase());
    points.unshift({ seq: entry.seq, text: Array.from(first).slice(0, 180).join("") });
    if (points.length === 5) break;
  }
  return points;
}
