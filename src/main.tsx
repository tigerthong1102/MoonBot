// Modified for StartupBot.
import { readReportLink } from "./lib/report-link";
import { PersonalBotControls } from "./lib/personal-bot-controls";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  previewBrowserSignIn, readSessionState, rememberTeamSignIn, takeBrowserSignInFromLocation, takePairingCodeFromLocation, takeInvitedEmailFromLocation,
} from "./lib/session";
import { bootstrapBrand, productName } from "./lib/brand";
import { t } from "./lib/i18n";
import { loadPageLanguage } from "./lib/language-preference";
import { applySkinChoice, readSkinChoice } from "./lib/skins";
import { restoreReading } from "./lib/chat-paper";
import { applyChatWidth, readChatWidth } from "./lib/chat-width";
import { applyChatTextSize, readChatTextSize } from "./lib/chat-text-size";
import { applyFont, readFont } from "./lib/fonts";
import { applySoftwareRendering } from "./lib/software-rendering";
import { loadTheme, startTheme } from "./lib/theme/runtime";
import { settleInterfaceMode } from "./lib/new-look";
import { BrowserSignInPage } from "./pair/BrowserSignInPage";
import { PairPage, TeamLeftPage } from "./pair/PairPage";
import { TEAM_LEFT_REFUSAL } from "../shared/cloud-hints";
import { HomeScreen, SignedOutAtHome } from "./components/HomeScreen";
import { PageBoundary } from "./components/PageBoundary";
import { endedBeforeReload, forgetEndedSession } from "./lib/session-ended";
import { signInGateShown } from "./lib/sign-in-gate";
import { startDesktopLaunchMarks } from "./lib/launch-marks";
import { bindBrowserSession, enterGuestMode, serverFetch } from "./lib/relay-server";
import { startFirstSnapshot } from "./state/first-snapshot";
import { shopLinkTarget } from "./lib/business-link";
import { scopePictures } from "./lib/browser-sent-pictures";
import { startStaleChunkGuard } from "./lib/stale-chunk";
import "./styles.css";

// Before first paint; settleInterfaceMode must run before applySkin writes omb-skin.
settleInterfaceMode();
applySkinChoice(readSkinChoice());
applyFont(readFont());
applySoftwareRendering();
applyChatWidth(readChatWidth());
applyChatTextSize(readChatTextSize());
restoreReading();
startTheme();
const pageLanguage = loadPageLanguage();

// The app is its own chunk, so these pages don't parse it. Everywhere else its fetch starts now, alongside the session
// read, instead of after it. A failed fetch renders as a throw, so PageBoundary offers a reload.
const PAGES_WITHOUT_THE_APP = new Set(["/home", "/pair", "/desktop-viewer", "/local-app"]);
// A chunk the server no longer serves (a redeploy mid-session) reloads the tab instead of leaving it on the error page.
startStaleChunkGuard();
const loadApp = () => import("./App").catch((error: unknown) => ({ default: (): never => { throw error; } }));
const reportLink = readReportLink(new URLSearchParams(location.search));
const hosted = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
// Cross-site navigation can omit Strict cookies on the initial HTML request.
// The same-origin session request remains authoritative on every visit.
const publicGuest = hosted && document.head.querySelector('meta[name="startupbot-guest"][content="1"]');
const returningToPlan = hosted && location.hash === "#plan-updated";
const guestPage = publicGuest ? import("./components/GuestChat") : null;
const withTheApp = !hosted && !reportLink && !PAGES_WITHOUT_THE_APP.has(location.pathname);
// Asked before the app's scripts, so it isn't queued behind them on a browser's few connections per server.
if (withTheApp) startFirstSnapshot();
const appPage = withTheApp ? loadApp() : null;
if (appPage) startDesktopLaunchMarks();

/** A team's name as its server describes itself to anyone (the descriptor's label), null when it can't say. */
const teamName = () => serverFetch("/.well-known/openmausbot/environment").then((res) => res.json() as Promise<{ label?: unknown; capabilities?: { cloudTeam?: unknown } }>)
  .then((descriptor) => (descriptor.capabilities?.cloudTeam === true && typeof descriptor.label === "string" ? descriptor.label : null), () => null);

async function chooseRoot(): Promise<React.ReactNode> {
  const home = window.ogb?.home;
  await pageLanguage;
  if (location.pathname === "/home" && home) return <HomeScreen bridge={home} manage={window.ogb?.cloudPlan?.manage} />;
  if (!hosted && location.pathname === "/pair") {
    const signIn = takeBrowserSignInFromLocation();
    if (signIn) {
      const preview = await previewBrowserSignIn(signIn);
      return preview ? <BrowserSignInPage credential={signIn} owner={preview.owner} team={preview.team} /> : <PairPage initialCode={null} reason={t("pair.browser.signInFailed")} />;
    }
    return <PairPage initialCode={takePairingCodeFromLocation()} initialEmail={takeInvitedEmailFromLocation()} />;
  }

  if (hosted && (location.pathname === "/referrals" || location.pathname === "/referrals/")) {
    enterGuestMode();
    const { referralSignIn } = await import("./components/ReferralSignIn");
    return referralSignIn();
  }

  const session = await readSessionState();
  if (hosted) {
    if (session.kind !== "session") {
      if (session.kind === "unauthenticated") scopePictures();
      enterGuestMode();
      const { GuestChat } = await (guestPage ?? import("./components/GuestChat"));
      return <GuestChat offline={session.kind === "unreachable"} />;
    }
    if (location.pathname === "/sign-in" && location.search) {
      const { billingReturn } = await import("./lib/web-billing");
      const destination = billingReturn(new URL(location.href));
      if (destination) {
        location.replace(destination);
        return null;
      }
    }
    const { watchSession } = await import("./components/BrowserAccount");
    bindBrowserSession(session.id, session.environmentId);
    watchSession(session.id);
    scopePictures(session.id);
    // Older Workers require a second lookup. Never treat an outage as a lost key.
    let connected = session.webConnected;
    if (connected === undefined) {
      const status = await serverFetch("/api/web/provider");
      if (!status.ok) throw Error("Provider status unavailable");
      connected = (await status.json()).connected;
    }
    const shop = location.pathname === "/" && shopLinkTarget(location.hash);
    if (shop && !connected && !session.personalBotControls && session.scopes.includes("admin")) {
      window.addEventListener("hashchange", () => {
        if (shopLinkTarget(location.hash) !== shop) location.reload();
      });
      const close = () => {
        history.replaceState(null, "", "/");
        location.reload();
      };
      if (shop === "zalo") {
        const { default: ZaloShopPanel } = await import("./components/ZaloShopPanel");
        return <ZaloShopPanel web intent="" close={close} />;
      }
      const { BusinessDialog } = await import("./components/BusinessApps");
      return <BusinessDialog web initial={shop} close={close} />;
    }
    const paidHome = location.pathname === "/" && (location.search === "?chat=startupbot" || returningToPlan);
    if (location.pathname === "/connect" || paidHome || !connected) {
      enterGuestMode();
      const { GuestChat } = await import("./components/GuestChat");
      return <GuestChat account={session} />;
    }
    startFirstSnapshot();
  }
  if (session.kind === "unauthenticated") {
    if (session.errorKey === "serverError.auth.teamLeft" || session.error === TEAM_LEFT_REFUSAL) {
      signInGateShown("team_left");
      return <TeamLeftPage team={await teamName()} />;
    }
    const ended = endedBeforeReload();
    signInGateShown(ended ? "session_ended" : "signed_out");
    const pair = (
      <PairPage
        initialCode={null}
        reason={ended ? t("pair.sessionEnded") : session.error}
        reasonKey={ended ? undefined : session.errorKey}
      />
    );
    return home ? <SignedOutAtHome bridge={home} fallback={pair} /> : pair;
  }
  forgetEndedSession();
  if (session.kind === "session") rememberTeamSignIn(session.teamSignIn);
  if (session.kind === "loopback" && session.trust === "service") {
    signInGateShown("service_trust");
    return <PairPage initialCode={null} reason={t("pair.serviceTrust")} />;
  }
  if (reportLink) {
    const { default: InternalReport } = await import("./components/app/InternalReport");
    return <InternalReport threadId={reportLink.threadId} messageId={reportLink.messageId} />;
  }
  if (location.pathname === "/desktop-viewer") {
    const { DesktopViewer } = await import("./components/DesktopViewer");
    return <DesktopViewer />;
  }
  if (location.pathname === "/local-app") {
    const { LocalAppWindow } = await import("./local-app-window");
    return <LocalAppWindow id={new URLSearchParams(location.search).get("id") ?? ""} />;
  }
  const { default: App } = await (appPage ?? loadApp());
  void loadTheme();
  if (hosted && session.kind === "session" && session.personalBotControls && !session.team && !session.cloudGuest) {
    return <PersonalBotControls.Provider value><App /></PersonalBotControls.Provider>;
  }
  return <App />;
}

// The hosted app has a fixed title in its HTML. Only self-hosted and desktop windows load custom branding.
if (!hosted) document.title = productName();
const opening = hosted ? document.getElementById("web-opening") : null;
function openingStatus(failed: boolean) {
  if (!opening?.isConnected) return;
  const label = opening.querySelector('[role="status"]');
  const link = opening.querySelector("a");
  if (label) label.textContent = failed ? t("settings.account.connectionFailed") : t("app.loading");
  if (link) link.textContent = t("page.broken.reload");
  if (failed) opening.querySelector("progress")?.remove();
}
if (opening) void pageLanguage.then(() => openingStatus(!opening.querySelector("progress")), () => openingStatus(true));
const launch = Promise.all([hosted ? null : bootstrapBrand(), chooseRoot(), pageLanguage]).then(([, root]) => {
  createRoot(document.getElementById("root")!).render(<StrictMode><PageBoundary>{root}</PageBoundary></StrictMode>);
});
if (opening) void launch.catch(() => openingStatus(true));
