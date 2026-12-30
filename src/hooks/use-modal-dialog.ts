// Modified for StartupBot.
import { useEffect, useRef, type RefObject } from "react";
import { imeComposing } from "@/lib/send-key";

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), details > summary:first-of-type, [tabindex]';

/** Whether a menu or list that this control opened is showing: then Escape is the control's, to close it. */
function opensPopupNow(target: EventTarget | null): boolean {
  const closest = (target as Partial<Element> | null)?.closest;
  return typeof closest === "function" && Boolean(closest.call(target, '[aria-haspopup][aria-expanded="true"], [role="combobox"][aria-expanded="true"]'));
}

function insideNestedDialog(target: EventTarget | null, dialog: HTMLElement): boolean {
  const closest = (target as Partial<Element> | null)?.closest;
  if (typeof closest !== "function") return false;
  const owner = closest.call(target, '[role="dialog"], [role="alertdialog"], dialog[open]');
  return owner !== null && owner !== dialog;
}

/** The dialog element needs `tabIndex={-1}` so it can take focus when it has no field to start in. */
export function useModalDialog(dialogRef: RefObject<HTMLElement | null>, onClose: () => void, { cycleTab = false } = {}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.contains(document.activeElement)) dialog.focus();
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter((element) => element.getAttribute("tabindex") !== "-1" && !element.closest("[hidden], [inert], details:not([open]) > :not(summary:first-of-type)"));
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (imeComposing(event) || opensPopupNow(event.target) || insideNestedDialog(event.target, dialog)) return;
        event.preventDefault();
        event.stopPropagation();
        if (imeComposing(event)) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      if (!controls.length) return event.preventDefault();
      // WebKit may skip every button, so native Tab can leave the overlay before a boundary receives focus.
      if (cycleTab && !event.ctrlKey && !event.metaKey && !imeComposing(event)) {
        const index = controls.findIndex(element => element === document.activeElement);
        const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
          : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        event.preventDefault();
        controls[next]!.focus();
        return;
      }
      const first = controls[0]!;
      const last = controls[controls.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement) || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", onKey);
    return () => {
      dialog.removeEventListener("keydown", onKey);
      previousFocus?.focus();
    };
  }, [dialogRef, cycleTab]);
}
