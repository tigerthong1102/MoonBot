# Orca attribution for the native apps

This proposal requires independent review before integration. It covers only two additional destinations for the existing copyright and permission notice. No upstream code, application change, dependency, icon or trademark is included.

| Proposed destination | Contents |
| --- | --- |
| Android assets at `android/app/src/main/assets/licenses/Orca-MIT.txt` | Full MIT license |
| iOS resources at `ios/App/Licenses/Orca-MIT.txt` | Full MIT license |

The [Orca source license](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/LICENSE) identifies Copyright (c) 2026 Lovecast Inc. It permits commercial use, modification and distribution subject to inclusion of the copyright and permission notice. Retain the warranty disclaimer as well. The proposed category A entries use the exact SHA-256 already pinned for [the web notice](../public/licenses/orca.txt). The [server notice](../third_party/orca/LICENSE) has the same bytes.

`ff1b611f80580d49f4b97e93a97b24eb050b0671b26b8afe16341fab699112f3`

The notices are proposed for native adaptations of the waiting-list display rules in Orca's [needs-you-fold.ts](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/shared/bots/needs-you-fold.ts) and [list-overflow.ts](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/shared/list-overflow.ts).

## Independent verification

Compare both existing notices and the pinned upstream text. Verify the policy diff changes only the two new review entries and leaves every existing pin, gate, import record and release decision intact. For the separate implementation review, compare both proposed files byte for byte to the web notice. Check the actual Android and iOS app resources before shipping. Product approval remains a separate decision.
