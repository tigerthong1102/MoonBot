import { loadLocale } from "@/lib/i18n";
import { productName } from "@/lib/brand";
import { inviteEdition } from "../../shared/friend-invite";
import { ReferralCredentials } from "./ReferralCredentials";
import entry from "../../shared/friend-invites/referral-entry.json";

const key = "startupbot.referrals.verifier";
const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account/referrals";
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

async function openReport(route: string, destination: string) {
  if (destination !== route) {
    const access = await fetch(destination, {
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
        const result = await fetch(route, {
          method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
          signal: AbortSignal.timeout(10000),
          headers: { "content-type": "application/json", "x-startupbot-web": "1", "x-startupbot-connect": "exchange" },
          body: JSON.stringify({ code, verifier }),
        });
        if (result.ok) {
          const check = await hasSession(route);
          if (check === "authenticated") {
            await openReport(route, destination);
            return true;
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
      return true;
    }
  } catch {
    // Private browsing settings and offline account services can disable SSO.
  }
  return false;
}

async function hasSession(route: string) {
  const check = await fetch(route, {
    method: "HEAD", credentials: "same-origin", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  return check?.ok ? check.headers.get("x-startupbot-referrals") : null;
}

// The Worker renders the private report itself. This screen is only sent to
// guests, including external navigations that omitted a SameSite=Strict cookie.
export async function referralSignIn() {
  const params = new URLSearchParams(location.search);
  const overview = params.get("view") === "overview";
  const edition = inviteEdition(params.get("lang"));
  const route = "/referrals" + (edition.id === "en" ? "" : "?lang=" + encodeURIComponent(edition.id));
  // An explicit overview link selects the private route. The Worker
  // independently checks the session, staff role and second factor.
  const destination = overview ? route.replace("/referrals", "/admin/ref") : route;
  const fragment = location.hash;
  history.replaceState(null, "", route + (overview ? (route.includes("?") ? "&" : "?") + "view=overview" : ""));
  const state = await hasSession(route);
  if (state === "authenticated") {
    await openReport(route, destination);
    return null;
  }
  if (state !== "signed-out" && await continueAccount(route, fragment, destination)) return null;
  await loadLocale(edition.tag);
  document.title = edition.strings.dashboard + " · " + productName();
  return <main dir={edition.dir} lang={edition.tag} className="flex h-full w-full overflow-auto bg-surface px-5 py-10 text-ink">
    <section className="m-auto w-full max-w-[540px] rounded-3xl border border-ink/10 bg-ink/[0.02] p-6 shadow-sm sm:p-9">
      <header className="mb-7 text-center">
        <img src="/startupbot-icon-192.png" alt="" className="mx-auto mb-3 size-16" />
        <p className="text-sm font-semibold text-ink-secondary">{productName()}</p>
        <h1 className="mt-1 text-[26px] font-semibold leading-tight tracking-tight">{edition.strings.dashboard}</h1>
      </header>
      <ReferralCredentials lang={edition.id} route={route} destination={destination} />
      <a href={issuer.replace("/account/referrals", "/account#referrals=") + encodeURIComponent(edition.id) + (overview ? "&view=overview" : "")}
        className="mt-3 flex min-h-11 items-center justify-center text-center text-sm text-accent-text" rel="noreferrer">
        {entry[edition.id as keyof typeof entry][0]}
      </a>
    </section>
  </main>;
}
