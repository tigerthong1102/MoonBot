// The SDK may use a provider credential supplied for this instance, or the cloud provider
// explicitly selected for it. A user's terminal session is independent of the SDK.
export const CLAUDE_SDK_SETUP = "Configure an API key or authorized cloud provider in Settings → AI → Providers. You can also use your separately installed Claude Code CLI in a terminal.";

export function hasClaudeSdkPayer(env: Record<string, string | undefined>): boolean {
  const key = env.ANTHROPIC_API_KEY?.trim();
  const token = env.ANTHROPIC_AUTH_TOKEN?.trim();
  if (key?.startsWith("sk-ant-oat") || token?.startsWith("sk-ant-oat") || env.CLAUDE_CODE_OAUTH_TOKEN) return false;
  if (key || (token && env.ANTHROPIC_BASE_URL?.trim())) return true;
  return env.CLAUDE_CODE_USE_BEDROCK === "1" || env.CLAUDE_CODE_USE_VERTEX === "1" || env.CLAUDE_CODE_USE_FOUNDRY === "1";
}
