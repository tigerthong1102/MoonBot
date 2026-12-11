export function matchesStoredBrief(text: string, saved: string): boolean {
  const limit = 12_000;
  if (saved === text.slice(0, limit)) return true;
  if (!text.includes("<attached-image")) return false;
  const normalise = (value: string) => value.replace(/<attached-(?:image|file)[\t ]+path="([^"\r\n]+)"/g,
    (_tag, path: string) => `<attached-file path="${path.split(/[\\/]/).at(-1)}"`);
  if (saved.length === limit) {
    const start = saved.lastIndexOf("<"), tail = saved.slice(start);
    const tag = '<attached-file path="';
    if (start >= 0 && (tag.startsWith(tail) || /^<attached-file[\t ]+path="[^"\r\n]*$/.test(tail)) &&
        normalise(text).startsWith(normalise(saved.slice(0, start)) + tag)) return true;
  }
  const source = normalise(text), recorded = normalise(saved);
  return saved.length === limit ? source.startsWith(recorded) : source === recorded;
}
