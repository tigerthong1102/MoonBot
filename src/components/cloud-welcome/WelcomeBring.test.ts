// Modified for StartupBot.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WelcomeBring } from "./WelcomeBring";

const bring = (team: boolean) => renderToStaticMarkup(createElement(WelcomeBring, { name: "Acme", desktop: true, cloudHasWork: false, team,
  headingRef: { current: null }, onTeam: () => {}, onFinish: () => {} }));

describe("an empty Cloud opened in a browser", () => {
  const inBrowser = (team: boolean) => renderToStaticMarkup(createElement(WelcomeBring, { name: "Acme", desktop: false, cloudHasWork: false, team,
    headingRef: { current: null }, onTeam: () => {}, onFinish: () => {} }));

  it("on a Team Cloud, starts fresh and points at no desktop app to bring a person's own bots", () => {
    const html = inBrowser(true);
    expect(html).toContain('data-bring-choice="fresh"');
    expect(html).not.toContain("data-bring-desktop");
    expect(html).not.toContain("Bots and chats on this Cloud");
  });

  it("on My Cloud, still says the desktop app brings everything", () => {
    expect(inBrowser(false)).toContain("Opening the desktop app can start an automatic transfer to this Cloud.");
  });
});

describe("the first setup step's promise", () => {
  it("on a Team Cloud, never says the bots on this computer come here by themselves", () => {
    const html = bring(true);
    expect(html).toContain("Team admins can access bots you create or move to Acme. Share them to give others access. Your other personal bots stay where they are.");
    expect(html).not.toContain("come here by themselves");
  });

  it("on My Cloud, says it as before", () => {
    expect(bring(false)).toContain("The StartupBot desktop app can automatically move your bots and their data to this Cloud. This may include chats, files, memory, routines, app connections, saved logins and API keys.");
  });
});
