import { activeLocale } from "@/lib/i18n";

/** Thai dictionary line breaking can split the noun for bot at the following word.
 * Keep that single term intact without inserting hidden characters in the copy. */
export function CloudDescription({ text }: { text: string }) {
  if (activeLocale() !== "th") return text;
  return text.split(/(บอท)/u).map((part, i) =>
    i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part,
  );
}
