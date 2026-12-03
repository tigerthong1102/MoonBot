# Zalo ClawBot session qualification

This isolated client tests the session response contract with injected fixtures. It is not loaded by StartupBot and does not provide a connection, secure credential storage, delivery, or user interface. Do not use real accounts, credentials, or QR material with this fixture.

The request and response shapes were reviewed against `@zalo-platforms/openclaw-zaloclawbot@0.1.4`, published by Zalo Platforms under MIT; its license is included in this directory. The npm integrity of the inspected package is `sha512-5IxZriHJYACLLGqkCPPsTP9tas62kXEOFqTFAFMdunAM3SPhIJwVFRp0WvoP/m7L2PX85weD0g8LOtxM93VDYg==`. See [Zalo's OpenClaw guide](https://bot.zapps.me/docs/build-personal-assistant-with-open-claw/) and the [OpenClaw channel documentation](https://github.com/openclaw/openclaw/blob/main/docs/channels/zaloclawbot.md).

The upstream documentation describes an owner-bound assistant. That does not establish access to an owner's existing Zalo conversations, a business OA, or customer messaging. Its use by StartupBot and its commercial terms need independent provider confirmation. The allowed QR domains and required identity fields here are conservative and have not been validated against a real session. A candidate is not verified until the bot and owner identities are confirmed through an authorized flow. Before any product integration, establish secure credential lifecycle, revocation, replay handling, and explicit owner consent.

Run `pnpm exec vitest run scripts/qualification/zalo-clawbot/session.test.ts`.
