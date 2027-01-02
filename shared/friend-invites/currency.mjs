// Browser locale coverage varies. Use the server's locale data and keep
// integer cents alongside the formatted amounts for all calculations.
export function referralAmounts(tag, values) {
  const usd = new Intl.NumberFormat(tag, { style: "currency", currency: "USD" });
  return Object.fromEntries([...new Set(values)].filter(Number.isSafeInteger)
    .map(cents => [cents, usd.format(cents / 100)]));
}
