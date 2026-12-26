import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { StoreContext } from "@/state/store";
import { OwnServerLink } from "@/components/PlaceAddSheet";

const root = createRoot(document.getElementById("root"));
const unexpected = () => { throw Error("Unexpected connection"); };
const data = { state: { config: {}, bots: [], rooms: [], threads: [] }, dispatch: unexpected };
const address = "https://studio.example.invalid";

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const inline = view === "connectionInline" || view === "connectionCode";
  const start = view === "connectionEmpty" ? null : { address, locked: true, title: t("connect.otherTitle") };
  const form = <OwnServerLink onBack={null} onConnected={unexpected} inline={inline} start={start} />;
  flushSync(() => root.render(
    <StoreContext.Provider value={data}>
      {inline ? <div data-settings-look="simple"><div data-settings-page-open="devices" className="mx-auto max-w-xl p-4 text-ink">{form}</div></div>
        : <div className="mx-auto max-w-xl text-ink">{form}</div>}
    </StoreContext.Provider>
  ));
  const link = document.querySelector("[data-own-server-link]");
  const input = document.querySelector("[data-own-server-code]");
  if (!link || link.value !== (start?.address ?? "") || Boolean(start) !== Boolean(input)) throw Error("Wrong connection fields " + code);
  if (start && document.querySelector("code")?.textContent !== "startupbot pair") throw Error("Missing pairing command " + code);
  const example = document.querySelector("[data-connect-example]");
  if (!start && (example?.textContent !== t("connect.addressPlaceholder") || link.getAttribute("aria-describedby") !== example.id)) throw Error("Missing address example " + code);
  if (example && getComputedStyle(example).direction !== document.documentElement.dir) throw Error("Wrong example direction " + code);
  if (link.dir !== "ltr" || document.querySelector("label button")) throw Error("Ambiguous address or action " + code);
  if (view === "connectionInline" && input.placeholder !== t("connect.codeFromServer")) throw Error("Missing code hint " + code);
  if (input && view !== "connectionInline") {
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "ABCD-EFGH-IJKL");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (input.dir !== "ltr" || input.value !== "ABCD-EFGH-IJKL") throw Error("Wrong pairing code " + code);
  }
  await document.fonts.ready;
};
