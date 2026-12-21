import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { CallModeMenu } from "@/components/CallView";
import { LiveKeyNeeded } from "@/components/LiveKeyNeeded";
import { StoreContext } from "@/state/store";
import { cacheDesktopCapabilities, initialDesktopCapabilities } from "@/lib/desktop";
import { liveDisclosure } from "@/lib/call-mode";

const root = createRoot(document.getElementById("root"));
const unexpected = () => { throw Error("Unexpected call fixture action"); };
window.fetch = unexpected;

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const windows = ["fish", "custom", "gemini", "codex"].includes(view);
  const provider = view.startsWith("override") ? "gemini" : view;
  const override = view === "overrideFish" ? "fish" : view === "overrideOpen" ? "openai" : undefined;
  const recipient = override ?? provider;
  const cloudHome = windows || view === "overrideOpen";
  const config = { live: { provider }, cloudHome };
  cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: {
    available: true, engine: windows ? "windows-speech" : "apple-speech", onDevice: true,
  } });
  const placement = windows ? "composer" : "header";
  const needsKey = view === "overrideOpen" || view === "overrideFish";
  flushSync(() => root.render(
    <StoreContext.Provider value={{ state: { config }, dispatch: unexpected }}>
      <div style={{ height: "100%", display: "flex", alignItems: windows ? "end" : "start", justifyContent: "end", padding: 16 }}>
        <div data-call-root={placement} className="relative" style={needsKey ? { width: "100%", maxWidth: 340, maxHeight: "100%", overflowY: "auto" } : { width: 72, height: 44 }}>
          {needsKey ? <LiveKeyNeeded override={override} /> :
            <CallModeMenu id="voice" placement={placement} mode="turns" onChoose={unexpected} onClose={unexpected} />}
        </div>
      </div>
    </StoreContext.Provider>
  ));
  const content = document.querySelector("[data-call-root]");
  const disclosure = recipient === "codex" ? t("call.live.disclosureCodex") : liveDisclosure({ cloudHome, [recipient]: true });
  if (!content?.textContent.includes(disclosure) || /call\.[a-zA-Z]+\./.test(content.textContent)) throw Error("Missing disclosure " + code + " " + view);
  if (needsKey && (!content.textContent.includes(t(override === "fish" ? "call.live.fishCost" : "call.live.cost")) ||
      !content.textContent.includes(t("call.live.workBilling")))) throw Error("Incomplete call cost");
  if (!needsKey && !content.textContent.includes(t(windows ? "call.mode.turnsHintWindows" : "call.mode.turnsHintMac"))) throw Error("Wrong listening hint");
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
};
