import { randomUUID } from "node:crypto";
import { confirmInboxPages } from "./twin-inbox-review.mjs";

// Only one owner-selected message is disclosed to the local text model after
// native review. Neither the private key nor a grant to post is shared.
export function registerPrivateTwin({
  page,
  origin,
  active,
  account,
  localRequest,
  inboxProof,
  localRuntime,
  translate,
  show,
}) {
  let busy = false;
  const route = "/api/ai-twin/inbox-generated";
  page.ipc.handle("personal-inbox:private-draft", async (event, input) => {
    const frame = event.senderFrame,
      runtime = localRuntime?.();
    const current = () =>
      !!runtime &&
      active() &&
      frame &&
      frame === page.mainFrame &&
      new URL(frame.url).origin === origin &&
      localRuntime() === runtime;
    if (
      busy ||
      !current() ||
      typeof input?.question !== "string" ||
      !input.question.trim() ||
      input.question.length > 1000 ||
      typeof input.account !== "string" ||
      typeof input.room !== "string" ||
      !/^[0-9a-f-]{36}$/.test(input.room) ||
      typeof input.title !== "string" ||
      input.title.length > 254
    )
      return null;
    busy = true;
    try {
      const valid = async () => current() && (await account()) === input.account && current();
      if (!(await valid())) return null;
      const response = await localRequest(route, {
        headers: inboxProof(route),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return { error: true };
      const { twin, provider } = await response.json();
      if (!twin || twin.paused || !provider) return { error: true };
      const dest = new URL(provider.destination);
      if (
        dest.origin !== provider.destination ||
        !["http:", "https:"].includes(dest.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(dest.hostname)
      )
        return { error: true };
      if (!(await valid())) return null;
      const allowed = await confirmInboxPages({
        fields: [provider.name, provider.model, provider.destination, input.title, input.room, input.question],
        show,
        translate,
        current,
        signal: AbortSignal.timeout(180000),
      });
      if (!allowed || !(await valid())) return null;
      const body = {
        id: twin.id,
        revision: twin.revision,
        key: provider.key,
        question: input.question,
        job: randomUUID(),
        useProvider: true,
      };
      const result = await localRequest(route, {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(25000),
        headers: { "content-type": "application/json", ...inboxProof(route, body) },
        body: JSON.stringify(body),
      });
      if (!result.ok || !(await valid())) return { error: true };
      const { answer } = await result.json();
      if (typeof answer !== "string" || !answer.trim() || answer.length > 750 || !current()) return { error: true };
      return { answer };
    } catch {
      return { error: true };
    } finally {
      busy = false;
    }
  });
}
