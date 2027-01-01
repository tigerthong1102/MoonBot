import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { desktopPrivacy, offTheGridForced, usageDataForced } from "./desktop-privacy.mjs";
import { readLastRunVersion } from "./startup-cache-eviction.mjs";

const configured = new WeakSet();
const streams = { production: "G-Z99Z5F09KX", testing: "G-68HNFBDDV7" };
const events = new Set(["ai_turn", "message_sent", "bot_created", "connector_connect", "call_started", "group_call_started",
  "mcp_connected", "computer_started", "computer_sharing_enabled", "automation_started",
  "room_created", "onboarding_completed", "mcp_apps_changed", "automations_opened", "computer_use_opened", "ai_twin_opened"]);
export function analyticsSilenced({ packaged, env, home }) {
  if (env.CI != null || env.OMB_SMOKE_TEST === "1" || env.STARTUPBOT_ANALYTICS_EXCLUDE === "1") return true;
  if (!packaged) return env.STARTUPBOT_GA4_QA !== "1";
  const automated = ["CODEX_THREAD_ID", "CODEX_CI", "PLAYWRIGHT_TEST_BASE_URL", "PLAYWRIGHT_WORKER_INDEX",
    "TEST_WORKER_INDEX", "VITEST", "XCTestConfigurationFilePath", "XCTestBundlePath"].some(key => env[key] != null);
  return env.STARTUPBOT_GA4_QA === "1" || automated
    || Boolean(home && existsSync(join(home, ".startupbot-exclude-analytics")));
}

export function accountKey(id, origin) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(id)) return null;
  if (origin && /^https:\/\/[a-z0-9.-]+$/.test(origin)) {
    id = "mobile-" + createHash("sha256").update(JSON.stringify([origin, id])).digest("hex");
  }
  return createHash("sha256").update("startupbot-ga4-v1:" + id).digest("hex");
}

// The tag runs in an empty sandbox with a separate session and no preload, app DOM or credentials.
function dimensions(environment, platform, version) {
  const os = { darwin: "macos", win32: "windows", linux: "linux" }[platform];
  return {surface: "desktop", environment, app_os: os, product_version: version};
}

export function tagPage(environment, clientId, platform, version) {
  const id = streams[environment];
  const fields = dimensions(environment, platform, version);
  if (!id || !fields.app_os || !/^[\w-]{32}$/.test(clientId) || !/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid analytics configuration");
  const config = {client_id: clientId, ...fields,
    send_page_view: false, page_location: "https://desktop.startupbot.ai/", page_title: "StartupBot", page_referrer: "",
    allow_google_signals: false, allow_ad_personalization_signals: false, ...(environment === "testing" && {debug_mode:true})};
  return `<!doctype html><meta name="referrer" content="no-referrer"><title>StartupBot</title>
<script>window.dataLayer=[];function gtag(){dataLayer.push(arguments)}
gtag("consent","default",{analytics_storage:"granted",ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"});
gtag("set",${JSON.stringify(config)});gtag("js",new Date());gtag("config","${id}",${JSON.stringify(config)});</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=${id}"></script>`;
}

export function createDesktopGa({ app, session, WebContentsView, prefs, readConfig, account, env = process.env }) {
  const testing = !app.isPackaged && env.STARTUPBOT_GA4_QA === "1";
  const environment = testing ? "testing" : "production";
  const previous = prefs.analyticsVersion?.() ?? readLastRunVersion(app.getPath("userData"));
  const version = app.getVersion();
  let view, loading, lastUser = null, started = false, generation = 0, pending = 0;
  function allowed() {
    return !analyticsSilenced({packaged: app.isPackaged, env, home: app.getPath("home")}) && prefs.analytics() === true && desktopPrivacy(readConfig, env).usageData;
  }
  function stop() {
    generation++;
    if (!view) return;
    const contents = view.webContents;
    view = loading = undefined;
    lastUser = null;
    if (!contents.isDestroyed()) contents.close();
  }
  async function send(name, engagement = 0, metrics) {
    // Only the private utility port supplies a third argument. Never accept a renderer payload.
    const detail = name === "ai_turn";
    if (detail && (!metrics || !started || !prefs.aiMetrics?.())) return;
    if (name === "stop") return stop();
    if (name !== "app_opened" && name !== "desktop_engagement" && !events.has(name)) return;
    if (name === "desktop_engagement" && (!Number.isInteger(engagement) || engagement <= 0 || engagement > 60000)) return;
    if (pending >= 32) return;
    pending++;
    try {
      if (!allowed()) return stop();
      const id = prefs.analyticsId();
      if (!id) return;
      if (!view || view.webContents.isDestroyed()) {
        const html = tagPage(environment, id, process.platform, version);
        const isolated = session.fromPartition("persist:ga4-" + id);
        isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
        isolated.setPermissionCheckHandler(() => false);
        if (!configured.has(isolated)) {
          configured.add(isolated);
          isolated.protocol.handle("https", request => {
            if (!view || !allowed()) return Response.error();
            const url = new URL(request.url);
            if (url.href === "https://desktop.startupbot.ai/") return new Response(html, {headers:{"content-type":"text/html"}});
            if (!["www.googletagmanager.com","www.google-analytics.com","region1.google-analytics.com","analytics.google.com"].includes(url.host)) return Response.error();
            // Ignore automatic web hits from the empty view, including those emitted before client_id is set.
            if (url.hostname !== "www.googletagmanager.com" &&
                (url.searchParams.get("tid") !== streams[environment] || url.searchParams.get("cid") !== id ||
                 ["page_view", "scroll"].includes(url.searchParams.get("en")))) return new Response(null, { status: 204 });
            return isolated.fetch(request, {bypassCustomProtocolHandlers:true, redirect:"error"});
          });
        }
        view = new WebContentsView({webPreferences:{session:isolated, sandbox:true, contextIsolation:true, nodeIntegration:false, devTools:false}});
        const wc = view.webContents;
        wc.setWindowOpenHandler(() => ({action:"deny"}));
        wc.on("will-navigate", event => event.preventDefault());
        loading = wc.loadURL("https://desktop.startupbot.ai/");
      }
      const current = generation;
      await loading;
      if (current !== generation || !allowed() || !view || (detail && !prefs.aiMetrics?.())) return;
      const user_id = accountKey(account(), env.STARTUPBOT_ACCOUNT_CHAT_ORIGIN || env.STARTUPBOT_MOBILE_ORIGIN);
      const names = started ? [] : ["app_opened"];
      if (!started && previous === null) names.push("app_first_open");
      if (!started && previous && previous !== version) names.push("app_updated");
      const opening = !started;
      started = true;
      if (name !== "app_opened") names.push(name);
      const params = detail ? metrics : name === "desktop_engagement"
        ? {engagement_time_msec: engagement} : {};
      const fields = dimensions(environment, process.platform, version);
      const identify = user_id === lastUser ? "" : `gtag("set",{user_id:${JSON.stringify(user_id)}});`;
      lastUser = user_id;
      await view.webContents.executeJavaScript(identify +
        names.map(event => `gtag("event","${event}",${JSON.stringify({...fields, ...(event === name ? params : {})})});`).join(""));
      if (opening && current === generation && allowed()) prefs.setAnalyticsVersion?.(version);
    } catch (error) { if (testing) console.error(error.message); stop(); } finally { pending--; }
  }
  send.syncAiMetrics = proc => {
    try {
      const enabled = !offTheGridForced(env) && !usageDataForced(env) && prefs.aiMetrics?.() === true
        && !analyticsSilenced({ packaged: app.isPackaged, env, home: app.getPath("home") });
      proc?.postMessage({ type: "startupbot:ai-consent", enabled });
    } catch {}
  };
  app.on("before-quit", stop);
  return send;
}
