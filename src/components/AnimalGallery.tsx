import { useState } from "react";
import { Check, Dices, Search } from "lucide-react";
import { animalCopy, animalLabel, searchAnimals } from "@/lib/animal-search";
import { useActiveLocale } from "@/lib/use-active-locale";
import { cn } from "@/lib/cn";
import { animalArt, animalLooks, animalSpecies, type AnimalBodyId } from "../../shared/bot-body";

export function AnimalGallery({ selected, disabled, onSelect }: {
  selected?: string | null;
  disabled: boolean;
  onSelect(id: AnimalBodyId): void;
}) {
  const [query, setQuery] = useState("");
  const locale = useActiveLocale();
  const items = searchAnimals(query, locale);
  const species = !query.trim() && animalSpecies(selected);
  const { title, search, random, empty } = animalCopy(locale);
  function choice(id: AnimalBodyId) {
    const label = animalLabel(id, locale);
    const { src, hue } = animalArt(id);
    return <button type="button" key={id} aria-label={label} title={label} disabled={disabled}
      aria-pressed={selected === id} onClick={() => onSelect(id)}
      className={cn("relative flex aspect-square min-h-10 min-w-0 items-center justify-center rounded-xl p-0.5 hover:bg-ink/5 focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-50",
        selected === id && "bg-accent/10 ring-2 ring-inset ring-accent-border")}>
      <img loading="lazy" decoding="async" src={src} alt="" width={44} height={44} draggable={false}
        style={hue ? { filter: `hue-rotate(${hue}deg)` } : undefined} className="size-full max-h-11 max-w-11 object-contain" />
      {selected === id && <Check className="absolute bottom-0 right-0 rounded-full bg-ink p-0.5 text-menu" size={15} aria-hidden />}
    </button>;
  }
  return (
    <section aria-label={title} className="my-2 min-w-0 rounded-xl border border-hairline/50 p-2">
      {species && <div data-animal-variants="" className="mb-2 grid grid-cols-3 gap-2 mx-auto max-w-48">
        {animalLooks(species).map(choice)}
      </div>}
      <div className="mb-2 flex min-w-0 items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-ink/5 px-2 py-1.5 text-ink-secondary">
          <Search size={15} aria-hidden />
          <input type="search" aria-label={search} placeholder={search} autoComplete="off" value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); } }}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
        </label>
        <button type="button" data-animal-shuffle="" aria-label={random} title={random} disabled={disabled || !items.length}
          className="flex size-10 items-center justify-center rounded-lg text-ink hover:bg-ink/10 disabled:opacity-50"
          onClick={() => {
            const others = items.filter(id => id !== selected);
            const pool = others.length ? others : items;
            onSelect(pool[Math.floor(Math.random() * pool.length)]!);
          }}><Dices size={19} aria-hidden /></button>
      </div>
      <div key={query} className="grid max-h-48 grid-cols-4 gap-1 overflow-y-auto overscroll-contain p-0.5 [@media(min-width:420px)]:grid-cols-5">
        {items.filter(id => !species || animalSpecies(id) !== species).map(choice)}
      </div>
      {!items.length && <p role="status" className="p-2 text-center text-sm text-ink-secondary">{empty}</p>}
    </section>
  );
}
