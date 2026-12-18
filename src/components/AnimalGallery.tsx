import { useState } from "react";
import { Check, Dices, Search } from "lucide-react";
import { animalLabel, searchAnimals } from "@/lib/animal-search";
import { activeLocale } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import type { AnimalBodyId } from "../../shared/bot-body";

export function AnimalGallery({ selected, disabled, onSelect }: {
  selected?: string | null;
  disabled: boolean;
  onSelect(id: AnimalBodyId): void;
}) {
  const [query, setQuery] = useState("");
  const items = searchAnimals(query);
  const locale = activeLocale();
  const vi = locale.startsWith("vi"), zh = locale.startsWith("zh"), tw = locale === "zh-tw";
  const title = vi ? "Linh vật" : zh ? "吉祥物" : "Animal gallery";
  const search = vi ? "Tìm con vật" : tw ? "搜尋動物" : zh ? "搜索动物" : "Find an animal";
  const shuffle = vi ? "Chọn ngẫu nhiên" : tw ? "隨機挑選" : zh ? "随机挑选" : "Surprise me";
  return (
    <section aria-label={title} className="my-2 min-w-0 rounded-xl border border-hairline/50 p-2">
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <span className="text-sm font-medium text-ink">{title} <span className="text-ink-secondary">· {items.length}</span></span>
        <button type="button" aria-label={shuffle} title={shuffle} disabled={disabled || !items.length}
          className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-ink hover:bg-ink/10 disabled:opacity-50"
          onClick={() => {
            const others = items.filter(id => id !== selected);
            const pool = others.length ? others : items;
            onSelect(pool[Math.floor(Math.random() * pool.length)]!);
          }}><Dices size={16} aria-hidden />{shuffle}</button>
      </div>
      <label className="mb-2 flex min-w-0 items-center gap-2 rounded-lg bg-ink/5 px-2 py-1.5 text-ink-secondary">
        <Search size={15} aria-hidden />
        <input type="search" aria-label={search} placeholder={search} autoComplete="off" value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); } }}
          className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
      </label>
      <div key={query} className="grid max-h-48 grid-cols-4 gap-1 overflow-y-auto overscroll-contain p-0.5 [@media(min-width:420px)]:grid-cols-5">
        {items.map(id => {
          const label = animalLabel(id);
          return <button type="button" key={id} aria-label={label} title={label} disabled={disabled}
            aria-pressed={selected === id} onClick={() => onSelect(id)}
            className={cn("relative flex aspect-square min-h-10 min-w-0 items-center justify-center rounded-xl p-0.5 hover:bg-ink/5 focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-50",
              selected === id && "bg-accent/10 ring-2 ring-inset ring-accent-border")}>
            <img loading="lazy" decoding="async" src={`/animals/${id}.png`} alt="" width={60} height={60}
              className="size-full max-h-11 max-w-11 object-contain" draggable={false} />
            {selected === id && <Check className="absolute bottom-0 right-0 rounded-full bg-ink p-0.5 text-menu" size={15} aria-hidden />}
          </button>;
        })}
      </div>
      {!items.length && <p role="status" className="p-2 text-center text-sm text-ink-secondary">{vi ? "Không tìm thấy con vật" : tw ? "找不到動物" : zh ? "未找到动物" : "No animals found"}</p>}
    </section>
  );
}
