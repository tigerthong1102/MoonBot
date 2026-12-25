const model = "gpt-4o-mini-2024-07-18";

export function checkPersonalQuote(quote, now = Date.now()) {
  if (quote?.provider !== "openai-direct" || quote.payer !== "personal" || quote.model !== model ||
      quote.context !== "current-and-up-to-four-recent-turns" || quote.billing !== "requires-reconciliation" ||
      quote.tariff?.id !== "standard-4om-v1" || !Number.isSafeInteger(quote.tariff.validFrom) ||
      !Number.isSafeInteger(quote.tariff.expiresAt) || now < quote.tariff.validFrom || now >= quote.tariff.expiresAt ||
      quote.reservedMicros !== 20122 || typeof quote.confirmation !== "string" || !/^[a-f0-9]{64}$/.test(quote.confirmation))
    throw Error("conflict");
}

export function matchesPersonalTurn(message, pending) {
  return message?.id === pending.sendId && message.role === "user" && message.kind === "text" &&
    message.provider === "openai-direct" && message.payer === "personal" &&
    message.model === model && message.text === pending.text;
}

async function delivered(request, scope, pending) {
  let page;
  try {
    page = await request("/api/threads/" + scope.threadId + "/messages?around=" + pending.sendId + "&limit=1");
  } catch (error) {
    if (error.message === "removed") return false;
    throw error;
  }
  if (page?.account !== scope.account || page.threadInstance !== scope.threadInstance ||
      page.historyGeneration !== scope.historyGeneration || page.messages?.length !== 1 ||
      !matchesPersonalTurn(page.messages[0], pending)) throw Error("uncertain");
  return true;
}

// The credential, pricing decision and quote stay outside the renderer.
export async function submitPersonal(request, view, pending, approve, current) {
  if (!approve || pending.model !== model) throw Error("conflict");
  if (pending.dispatched) {
    const found = await delivered(request, view.scope, pending);
    if (!current()) throw Error("uncertain");
    if (found) return true;
  }
  const path = "/api/bots/" + view.bot + "/personal-";
  const body = { ...view.scope, id: pending.sendId, prompt: pending.text, provider: "openai-direct",
    payer: "personal", model, storedKey: true };
  const quote = await request(path + "quote", body);
  checkPersonalQuote(quote);
  if (!current()) return false;
  let approval;
  try {
    approval = await approve(quote.confirmation, pending.text);
  } catch {
    throw Error("phoneOnly");
  }
  if (!approval || !current()) return false;
  checkPersonalQuote(quote);
  pending.dispatched = true;
  const result = await request(path + "messages", { ...body, confirmation: quote.confirmation, approval }, 105000);
  if (!current() || result?.ok !== true || result.id !== body.id || result.threadId !== body.threadId ||
      result.provider !== body.provider || result.payer !== body.payer || result.model !== model) throw Error("uncertain");
  return true;
}
