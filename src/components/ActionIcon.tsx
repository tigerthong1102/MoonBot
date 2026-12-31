import { ArrowLeft, ArrowRight, ArrowUpRight, Check, Copy, Download, Link2, Pencil, RefreshCw, Settings, Undo2, X } from "lucide-react";

const actions = { ArrowLeft, ArrowRight, ArrowUpRight, Check, Copy, Download, Link2, Pencil, RefreshCw, Settings, Undo2, X };

export function ActionIcon({ name, label }: { name: keyof typeof actions; label: string }) {
  const Glyph = actions[name];
  return <>
    <Glyph size={16} aria-hidden="true" className={`ui-action-icon mx-auto shrink-0${name === "ArrowLeft" || name === "ArrowRight" || name === "Undo2" ? " rtl:-scale-x-100" : ""}`} />
    <span className="sr-only">{label}</span>
  </>;
}
