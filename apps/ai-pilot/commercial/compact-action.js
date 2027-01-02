const actions = {
  close: "M6 6L18 18M6 18L18 6",
  refresh: "M21 3V9H15M3 21V15H9M21 9A9.5 9.5 0 0 0 4 7M3 15A9.5 9.5 0 0 0 20 17",
  copy: "M8 8H20V21H8ZM4 16H3V3H15V4",
  link: "M10 13A5 5 0 0 0 17 13L20 10A5 5 0 0 0 13 3L11 5M14 11A5 5 0 0 0 7 11L4 14A5 5 0 0 0 11 21L13 19",
  edit: "M4 16L17 3L21 7L8 20L3 21Z M14 6L18 10",
  open: "M14 3H21V10 M21 3L10 14 M10 5H4Q3 5 3 6V20Q3 21 4 21H18Q19 21 19 20V14",
  folder: "M3 18V5H10L12 8H20V11M3 19L6 11H22L19 19Z",
};

export function compactAction(button, kind, label) {
  if (!label || !Object.hasOwn(actions,kind)) return;
  button.title = label;
  button.setAttribute("aria-label",label);
  button.classList.add("compact-action");
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  for (const [key,value] of Object.entries({
    viewBox:"0 0 24 24", width:18, height:18, fill:"none", stroke:"currentColor",
    "stroke-width":2, "stroke-linecap":"round", "stroke-linejoin":"round", "aria-hidden":"true",
  })) svg.setAttribute(key,String(value));
  const path = document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d",actions[kind]);
  svg.append(path);
  button.replaceChildren(svg);
  if (kind === "copy" || kind === "link") {
    let timer;
    return () => {
      clearTimeout(timer);
      path.setAttribute("d","M4 12L9 17L20 6");
      timer = setTimeout(() => path.setAttribute("d",actions[kind]),1500);
    };
  }
}
