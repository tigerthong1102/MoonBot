// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/main/browser/element-grab/grab-guest-react-script.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
import { createHash, randomUUID } from "node:crypto";
import type { BrowserPick } from "../../../shared/browser-pick.ts";
import type { CdpPage } from "../cdp/page.ts";
import { valueInWorld } from "../cdp/evaluate.ts";
import { SELECTOR_HELPERS } from "./element-selector.ts";

interface Target { selector: string; viewport: string; documentId: number }
interface Anchor extends Target { route: string }
const anchors = new WeakMap<CdpPage, Map<string, Anchor>>();
const routeId = (page: CdpPage) => createHash("sha256").update(page.url()).digest("hex");

interface Pick extends Target {
  pick: BrowserPick;
  text: string;
  clip: { x: number; y: number; width: number; height: number; scale: number } | null;
}

export interface ElementEvidence {
  pick: BrowserPick;
  anchor: string | null;
  text: string;
  image: string | null;
}

// Inspect in the isolated world. Never serialize form values or arbitrary attributes.
// Screenshots are limited to small, unobstructed static leaves with no embedded controls.
export const inspectAt = (x: number, y: number, expected?: Target) => `(() => {
  ${SELECTOR_HELPERS}
  const expected = ${JSON.stringify(expected ? { selector: expected.selector, viewport: expected.viewport, documentId: expected.documentId } : null)};
  if (expected && (expected.documentId !== performance.timeOrigin || !isUniqueSelector(expected.selector))) return null;
  const el = expected ? document.querySelector(expected.selector) : document.elementFromPoint(${Number(x)}, ${Number(y)});
  if (!el || !['http:', 'https:'].includes(location.protocol)) return null;
  const sensitive = 'input, textarea, select, iframe, frame, canvas, video, [contenteditable], [autocomplete], [role="textbox"]';
  if (el.closest(sensitive) || el.isContentEditable || el.shadowRoot) return null;
  const tag = el.localName;
  const declared = el.getAttribute('role');
  const role = (declared && /^[a-z-]{1,40}$/.test(declared) && !containsSecret(declared) ? declared : '') || ({button:'button', a:'link', img:'img', h1:'heading', h2:'heading'})[tag] || '';
  function shouldSkipReactName(name) {
    if (!name || name.length <= 2) return true;
    return /^(Fragment|Root|Routes|Route|Outlet|Provider|Consumer|Profiler|Suspense)$/.test(name) ||
      /(?:Boundary|BoundaryHandler|Router|Provider|Consumer|Context|Wrapper)$/.test(name) ||
      /^(Inner|Outer|Client|Server|RSC|Dev|React|Hot)/.test(name);
  }

  function cleanSourcePath(path) {
    if (!path) return '';
    return String(path)
      .replace(/[?#].*$/, '')
      .replace(/^turbopack:\\/\\/\\/\\[project\\]\\//, '')
      .replace(/^webpack-internal:\\/\\/\\/\\.\\//, '')
      .replace(/^webpack-internal:\\/\\/\\//, '')
      .replace(/^webpack:\\/\\/\\/\\.\\//, '')
      .replace(/^webpack:\\/\\/\\//, '')
      .replace(/^turbopack:\\/\\/\\//, '')
      .replace(/^https?:\\/\\/[^/]+\\//, '')
      .replace(/^file:\\/\\/\\//, '/')
      .replace(/^\\([^)]+\\)\\/\\.\\//, '')
      .replace(/^\\.\\//, '');
  }

  const safeClass = (node) => getStableClasses(node, 4).filter(c => /^[a-zA-Z_-][a-zA-Z0-9_-]{0,39}$/.test(c));
  const chain = [];
  let component = '', source = '';
  for (let node = el; node && chain.length < 12; node = node.parentElement) {
    chain.unshift([node.localName, ...safeClass(node)].join('.'));
    const comp = node.getAttribute('data-component') || node.getAttribute('data-react-component') || '';
    const file = cleanSourcePath((node.getAttribute('data-source') || node.getAttribute('data-inspector') || '').slice(0, 400));
    if (!component && !shouldSkipReactName(comp) && /^[A-Z][A-Za-z0-9_.]{0,79}$/.test(comp) && !containsSecret(comp)) component = comp;
    if (!source && !containsSecret(file) && /^(?:(?:src|app|pages|components)\\/)?(?:[A-Za-z0-9_-]+\\/)*[A-Za-z0-9_-]+\\.(?:jsx?|tsx?|vue|svelte)(?::[0-9]+){0,2}$/.test(file) && file.length <= 200) source = file;
  }
  const label = el.getAttribute('aria-label') || (el.childElementCount === 0 ? el.textContent : '') || '';
  const name = containsSecret(label) ? '' : label.trim().slice(0, 120);
  const css = getComputedStyle(el);
  const selector = buildSelector(el);
  const style = ['display', 'color', 'background-color', 'font-size', 'font-weight', 'padding', 'border-radius']
    .map(key => key + ': ' + css.getPropertyValue(key)).join('; ').slice(0, 400);
  const viewport = 'Viewport: ' + innerWidth + ' × ' + innerHeight + ' CSS px · DPR ' + devicePixelRatio;
  if (expected && (expected.viewport !== viewport || selector !== expected.selector)) return null;
  const text = [location.origin, viewport, '<' + tag + '>', role.slice(0, 40), name, selector,
    source, component, style].filter(Boolean).join('\\n');
  const rect = el.getBoundingClientRect();
  const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  const w = Math.min(innerWidth, rect.right) - left, h = Math.min(innerHeight, rect.bottom) - top;
  if (expected && (w < 1 || h < 1 || document.elementFromPoint(left+w/2, top+h/2) !== el)) return null;
  let clip = null;
  if (['a','button','span','p','label','h1','h2','h3'].includes(tag) && !el.childElementCount &&
      !containsSecret(label) && !containsSecret(el.textContent) && w >= 2 && h >= 2 && w <= 768 && h <= 192) {
    const fields = document.querySelectorAll(sensitive);
    const clear = [0.1,0.5,0.9].every(dx => [0.1,0.5,0.9].every(dy => document.elementFromPoint(left+w*dx, top+h*dy) === el));
    if (clear && fields.length <= 500 && !Array.from(fields).some(field => {
      const r = field.getBoundingClientRect();
      return r.right > left && r.left < left + w && r.bottom > top && r.top < top + h;
    })) clip = { x: scrollX + left, y: scrollY + top, width: w, height: h, scale: Math.min(1, 1/devicePixelRatio) };
  }
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(tag)) return null;
  const pick = { kind: 'browser', what: 'element', pageUrl: location.origin, title: '',
    viewport: { width: innerWidth, height: innerHeight }, scroll: {x: scrollX, y: scrollY},
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    element: { tag, role: role.slice(0, 40), text: name, selector, html: '', style,
      path: chain.join(' > ').slice(0, 600), ...(component ? { component } : {}), ...(source ? { source } : {}) } };
  return {text, clip, pick, selector: isUniqueSelector(selector) && document.querySelector(selector) === el ? selector : '',
    viewport, documentId: performance.timeOrigin};
})()`;

export async function elementOutline(page: CdpPage, x: number, y: number) {
  if (![x, y].every(n => Number.isFinite(n) && n >= 0)) return null;
  const expression = "(() => { const el = document.elementFromPoint(" + x + "," + y + ");" +
    "if (!el || el.closest('input, textarea, select, iframe, frame, canvas, video, [contenteditable], [autocomplete], [role=textbox]')) return null;" +
    "const { x, y, width, height } = el.getBoundingClientRect(); return { rect: {x, y, width, height}, viewport: { width: innerWidth, height: innerHeight } }; })()";
  return valueInWorld<{ rect: BrowserPick["rect"]; viewport: BrowserPick["viewport"] } | null>(page.frames, page.frames.mainFrameId, expression);
}

export async function elementEvidence(page: CdpPage, x: number, y: number, anchor?: string): Promise<ElementEvidence | null> {
  if (![x, y].every(n => Number.isFinite(n) && n >= 0)) return null;
  const route = routeId(page);
  const saved = anchors.get(page) ?? new Map<string, Anchor>();
  anchors.set(page, saved);
  const expected = anchor === undefined ? undefined : saved.get(anchor);
  if (anchor !== undefined && expected?.route !== route) return null;
  const expression = inspectAt(x, y, expected);
  const read = () => valueInWorld<Pick | null>(page.frames, page.frames.mainFrameId, expression);
  const before = await read();
  if (!before) return null;
  const finish = (image: string | null): ElementEvidence | null => {
    if (routeId(page) !== route) return null;
    const { selector, viewport, documentId, text, pick } = before;
    if (!selector) return { text, image, pick, anchor: null };
    const previous = [...saved].find(([, a]) => a.route === route && a.documentId === documentId && a.selector === selector && a.viewport === viewport);
    const id = previous?.[0] ?? randomUUID();
    saved.set(id, { selector, viewport, documentId, route });
    if (saved.size > 128) saved.delete(saved.keys().next().value!);
    return { text, image, pick, anchor: id };
  };
  if (!before.clip) return finish(null);
  const shot = await page.session.send<{ data: string }>("Page.captureScreenshot", {
    format: "png", fromSurface: true, captureBeyondViewport: false, clip: before.clip,
  }).catch(() => null);
  const after = await read();
  if (JSON.stringify(before) !== JSON.stringify(after)) return null;
  return finish(shot && shot.data.length <= 512_000 ? shot.data : null);
}

export type EvidenceMessage =
  | { type: "elementOutline"; requestId: string; outline: Awaited<ReturnType<typeof elementOutline>> }
  | { type: "elementEvidence"; requestId: string; evidence: ElementEvidence | null };

export async function answerElement(page: CdpPage, message: Readonly<Record<string, unknown>>,
  current: () => boolean, paused: (work: () => Promise<ElementEvidence | null>) => Promise<ElementEvidence | null>,
  push: (reply: EvidenceMessage) => void) {
  const { requestId, x, y, anchor } = message;
  if (typeof requestId !== "string" || requestId.length > 64 || typeof x !== "number" || typeof y !== "number") return;
  if (message.type === "elementOutline") {
    const outline = current() ? await elementOutline(page, x, y).catch(() => null) : null;
    push({ type: "elementOutline", requestId, outline: current() ? outline : null });
    return;
  }
  if (anchor !== undefined && (typeof anchor !== "string" || anchor.length > 64)) return;
  const route = routeId(page);
  const valid = () => current() && routeId(page) === route;
  const evidence = valid() ? await paused(async () => valid() ? elementEvidence(page, x, y, anchor) : null).catch(() => null) : null;
  push({ type: "elementEvidence", requestId, evidence: valid() ? evidence : null });
}
