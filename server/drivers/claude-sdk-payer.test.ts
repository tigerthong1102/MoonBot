import { describe, expect, it } from "vitest";
import { hasClaudeSdkPayer } from "./claude-sdk-payer.ts";

describe("the Claude SDK payment route", () => {
  it("accepts a supplied key, a configured gateway or a selected cloud account", () => {
    expect(hasClaudeSdkPayer({ ANTHROPIC_API_KEY: "example-key" })).toBe(true);
    expect(hasClaudeSdkPayer({ ANTHROPIC_BASE_URL: "https://gateway.example", ANTHROPIC_AUTH_TOKEN: "example-token" })).toBe(true);
    for (const route of ["BEDROCK", "VERTEX", "FOUNDRY"]) expect(hasClaudeSdkPayer({ [`CLAUDE_CODE_USE_${route}`]: "1" })).toBe(true);
  });

  it("refuses consumer OAuth, including when pasted into a provider key or gateway token", () => {
    expect(hasClaudeSdkPayer({})).toBe(false);
    expect(hasClaudeSdkPayer({ CLAUDE_CONFIG_DIR: "/example/terminal-profile" })).toBe(false);
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      expect(hasClaudeSdkPayer({ ANTHROPIC_BASE_URL: "https://gateway.example", [key]: "sk-ant-oat01-example" })).toBe(false);
    }
  });
});
