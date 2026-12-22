# Usage analytics

Usage sharing is optional. You can turn **Help improve StartupBot** on or off in **Settings → Privacy** on desktop, iPhone and Android. Google Analytics stays off until you agree. You can use StartupBot without sharing usage data.

## Data shared

After you agree, Google Analytics 4 receives feature events, platform, version, session and engagement information, a random installation identifier and, when available, a pseudonymous account identifier. Google also processes network and device information. We do not include conversations, prompts, documents, screenshots, terminal commands, passwords or API keys in analytics. Advertising personalization is disabled.

Desktop uses a separate Google tag context on macOS, Windows and Linux. Android and iOS use Google Analytics for Firebase. Turning sharing off stops future measurement and resets local analytics identity. It does not erase previously received data. See [Google's data practices](https://policies.google.com/technologies/partner-sites).

### Optional AI usage statistics on desktop

**Settings → Privacy → Share AI usage statistics** requires usage sharing and starts off. Turning off general sharing also clears this choice. If enabled, each eligible AI turn sends its public model identifier (or “other”), engine category, trigger, completion status, duration, tool and error counts, token counts, billing type and reported or estimated cost to Google Analytics. The same installation and optional coded account identifiers apply. These events help compare model reliability, speed and cost. A turn can be one step of a longer task. No task descriptions, tool arguments or error messages are sent. Turning this option off stops future reports. It does not remove data already received.

## Events

Firebase can also record automatic events such as first_open, app_update, session_start and user_engagement. First opens reflect measured installations, not all downloads.

| Custom event | Platforms |
| --- | --- |
| `agent_profile_opened` | Mobile |
| `ai_twin_opened` | Desktop and mobile |
| `ai_turn` | Desktop, separate opt-in |
| `app_first_open` | Desktop |
| `app_opened` | Desktop and mobile |
| `app_updated` | Desktop |
| `automation_started` | Desktop |
| `automations_opened` | Desktop and mobile |
| `bot_created` | Desktop |
| `call_started` | Desktop |
| `computer_sharing_enabled` | Desktop |
| `computer_started` | Desktop |
| `computer_use_opened` | Mobile |
| `connector_connect` | Desktop |
| `connectors_opened` | Mobile |
| `desktop_engagement` | Desktop |
| `group_call_started` | Desktop |
| `local_twin_opened` | Mobile |
| `mcp_apps_changed` | Desktop |
| `mcp_connected` | Desktop |
| `message_sent` | Desktop and mobile |
| `onboarding_completed` | Desktop |
| `room_created` | Desktop |
