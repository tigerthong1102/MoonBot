const model = "gpt-4o-mini-2024-07-18";

export function checkPersonalQuote(quote, now = Date.now()) {
  if (quote?.provider !== "openai-direct" || quote.payer !== "personal" || quote.model !== model ||
      quote.context !== "current-and-up-to-four-recent-turns" || quote.billing !== "requires-reconciliation" ||
      quote.tariff?.id !== "standard-4om-v1" || !Number.isSafeInteger(quote.tariff.validFrom) ||
      !Number.isSafeInteger(quote.tariff.expiresAt) || now < quote.tariff.validFrom || now >= quote.tariff.expiresAt ||
      quote.reservedMicros !== 20122 || typeof quote.confirmation !== "string" || !/^[a-f0-9]{64}$/.test(quote.confirmation))
    throw Error("conflict");
}

// The credential, pricing decision and quote stay outside the renderer.
export async function submitPersonal(request, view, pending, approve, current) {
  if (!approve || pending.model !== model) throw Error("conflict");
  const path = "/api/bots/" + view.bot + "/personal-";
  const body = { ...view.scope, id: pending.sendId, prompt: pending.text, provider: "openai-direct",
    payer: "personal", model, storedKey: true };
  const quote = await request(path + "quote", body);
  checkPersonalQuote(quote);
  if (!current() || await approve() !== true || !current()) return false;
  checkPersonalQuote(quote);
  const result = await request(path + "messages", { ...body, confirmation: quote.confirmation }, 105000);
  if (!current() || result?.ok !== true || result.id !== body.id || result.threadId !== body.threadId ||
      result.provider !== body.provider || result.payer !== body.payer || result.model !== model) throw Error("uncertain");
  return true;
}
