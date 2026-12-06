# Zalo ClawBot session qualification

This isolated client tests the session response contract with injected fixtures. It is not loaded by StartupBot and does not provide a connection, secure credential storage, delivery, or user interface. Do not use real accounts, credentials, or QR material with this fixture.

The request and response shapes were reviewed against `@zalo-platforms/openclaw-zaloclawbot@0.1.4`, published by Zalo Platforms under MIT; its license is included in this directory. The npm integrity of the inspected package is `sha512-5IxZriHJYACLLGqkCPPsTP9tas62kXEOFqTFAFMdunAM3SPhIJwVFRp0WvoP/m7L2PX85weD0g8LOtxM93VDYg==`. See [Zalo's OpenClaw guide](https://bot.zapps.me/docs/build-personal-assistant-with-open-claw/) and the [OpenClaw channel documentation](https://github.com/openclaw/openclaw/blob/main/docs/channels/zaloclawbot.md).

The upstream documentation describes an owner-bound assistant. That does not establish access to an owner's existing Zalo conversations, a business OA, or customer messaging. Its use by StartupBot and its commercial terms need independent provider confirmation. A real session returned a bot token without bot or owner IDs; a token-only result is an unverified candidate. The allowed QR domains and account ownership still need further real-world validation. Confirm the bot through Zalo and bind the owner through a separate authorized challenge before using a candidate. Before any product integration, establish secure credential lifecycle, revocation, replay handling, and explicit owner consent.

Run `pnpm exec vitest run scripts/qualification/zalo-clawbot/session.test.ts`.

The offline round-trip fixture passes a token-only candidate to the existing
Zalo Bot qualification flow after checking bot identity. It requires explicit
attestations that the bot is dedicated, one test reply is authorized, and the
provider operation has been independently confirmed to cost zero. Those
attestations are not evidence of pricing. The challenge establishes access to
the test conversation, not an independently verified owner identity. The
fixture does not connect StartupBot, enable automatic replies, or prove a real
message was received or delivered. Run `pnpm exec vitest run
scripts/qualification/zalo-clawbot/roundtrip.test.ts
server/zalo-official-roundtrip.test.ts` for the isolated regression.
