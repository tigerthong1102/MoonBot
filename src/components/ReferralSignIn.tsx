import { serverFetch } from "@/lib/relay-server";
import { activeLocale, loadLocale } from "@/lib/i18n";
import { productName } from "@/lib/brand";
import { inviteEdition } from "../../shared/friend-invite";
import { ReferralCredentials } from "./ReferralCredentials";
import entry from "../../shared/friend-invites/referral-entry.json";

const key = "startupbot.referrals.verifier";
const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account/referrals";
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

async function openReport(route: string, destination: string) {
  if (destination !== route) {
    const access = await serverFetch(destination, {
      method: "HEAD", credentials: "same-origin", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (access?.ok) { location.replace(destination); return; }
  }
  location.replace(route);
}

// Keep the verifier in this tab. A different tab, an expired ticket or a
// blocked storage API must fall back to the regular sign-in without a loop.
async function continueAccount(route: string, fragment: string, destination: string) {
  try {
    if (fragment.startsWith("#continue=")) {
      const code = fragment.slice("#continue=".length);
      const verifier = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      if (verifier && /^[A-Za-z0-9]{48}$/.test(code)) {
        const result = await serverFetch(route, {
          method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
          signal: AbortSignal.timeout(10000),
          headers: { "content-type": "application/json", "x-startupbot-web": "1", "x-startupbot-connect": "exchange" },
          body: JSON.stringify({ code, verifier }),
        });
        if (result.status === 409) return "conflict";
        if (result.ok || result.status === 404) {
          const check = await hasSession(route);
          if (check === "authenticated") {
            if (!result.ok) return "conflict";
            await openReport(route, destination);
            return "redirected";
          }
        }
      }
    } else {
      const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      sessionStorage.setItem(key, verifier);
      const target = new URL(issuer + new URL(route, location.origin).search);
      if (destination !== route) target.searchParams.set("view", "overview");
      location.replace(target.href + "#" + challenge);
      return "redirected";
    }
  } catch {
    // Private browsing settings and offline account services can disable SSO.
  }
  return "unavailable";
}

async function hasSession(route: string) {
  const check = await serverFetch(route, {
    method: "HEAD", credentials: "same-origin", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!check?.ok) return "unknown";
  return check.headers.get("x-startupbot-referrals") ?? "guest";
}

export async function referralSignIn() {
  const params = new URLSearchParams(location.search);
  const overview = params.get("view") === "overview";
  const requested = params.get("lang");
  const edition = inviteEdition(requested ?? activeLocale());
  const route = "/referrals?lang=" + encodeURIComponent(edition.id);
  const fragment = location.hash;
  const destination = overview ? route.replace("/referrals", "/admin/ref") : route;
  history.replaceState(null, "", route + (overview ? "&view=overview" : ""));
  const state = await hasSession(route);
  const returning = fragment.startsWith("#continue=");
  if (state === "authenticated" && !returning) {
    await openReport(route, destination);
    return null;
  }
  const handoff = state === "guest" || (returning && state === "authenticated") ? await continueAccount(route, fragment, destination) : null;
  if (handoff === "redirected") return null;
  await loadLocale(edition.tag);
  document.title = edition.strings.dashboard + " · " + productName();
  return <main dir={edition.dir} lang={edition.tag} className="flex h-full w-full overflow-auto bg-app px-[min(5vw,1.25rem)] py-[min(8vw,2.5rem)] text-ink">
    <section data-account-entry="" className="m-auto w-full min-w-0 max-w-[540px] [overflow-wrap:anywhere] rounded-3xl border border-ink/10 bg-ink/[0.02] p-[min(5vw,1.5rem)] shadow-sm sm:p-9">
      <header className="mb-7 text-center">
        <img src="/startupbot-icon-192.png" alt="" className="mx-auto mb-3 size-16" />
        <p className="text-sm font-semibold text-ink-secondary">{productName()}</p>
        <h1 className="mt-1 text-[length:var(--sb-title)] font-semibold leading-6 tracking-tight">{edition.strings.dashboard}</h1>
      </header>
      <ReferralCredentials lang={edition.id} route={route} destination={destination} accountChanged={handoff === "conflict"} />
      <a href={issuer.replace("/account/referrals", "/account#referrals=") + encodeURIComponent(edition.id) + (overview ? "&view=overview" : "")}
        className="mt-3 flex min-h-11 items-center justify-center text-center text-sm text-accent-text" rel="noreferrer">
        {entry[edition.id as keyof typeof entry][0]}
      </a>
    </section>
  </main>;
}
