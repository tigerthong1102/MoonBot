import { loadLocale } from "@/lib/i18n";
import { productName } from "@/lib/brand";
import { inviteEdition } from "../../shared/friend-invite";
import { BrowserEmailSignIn } from "./BrowserEmailSignIn";

// The Worker renders the private report itself. This screen is only sent to
// guests, including external navigations that omitted a SameSite=Strict cookie.
export async function referralSignIn() {
  const edition = inviteEdition(new URLSearchParams(location.search).get("lang"));
  const route = "/referrals" + (edition.id === "en" ? "" : "?lang=" + encodeURIComponent(edition.id));
  history.replaceState(null, "", route);
  const check = await fetch(route, {
    method: "HEAD", credentials: "same-origin", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (check?.ok && check.headers.get("x-startupbot-referrals") === "authenticated") {
    location.replace(route);
    return null;
  }
  await loadLocale(edition.tag);
  document.title = edition.strings.dashboard + " · " + productName();
  return <main dir={edition.dir} lang={edition.tag} className="flex h-full w-full overflow-auto bg-surface px-5 py-10 text-ink">
    <section className="m-auto w-full max-w-[540px] rounded-3xl border border-ink/10 bg-ink/[0.02] p-6 shadow-sm sm:p-9">
      <header className="mb-7 text-center">
        <img src="/startupbot-icon-192.png" alt="" className="mx-auto mb-3 size-16" />
        <p className="text-sm font-semibold text-ink-secondary">{productName()}</p>
        <h1 className="mt-1 text-[26px] font-semibold leading-tight tracking-tight">{edition.strings.dashboard}</h1>
      </header>
      <BrowserEmailSignIn onSignedIn={async () => { location.replace(route); }} />
    </section>
  </main>;
}
