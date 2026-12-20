# StartupBot branding audit

Baseline: f8743c457537becc691bb982801b34be212815aa. This inventory does not establish complete trademark or copyright clearance.

| Surface | Status | Evidence / remaining work |
| --- | --- | --- |
| Desktop product / app ID | IMPLEMENTED, NOT RELEASE QUALIFIED | electron-builder uses StartupBot and ai.startupbot.desktop. No installer was built in this review task. |
| Electron and harness data | IMPLEMENTED, PLATFORM ACCEPTANCE PENDING | StartupBot userData and .startupbot are distinct from upstream data; preserve compatibility identifiers rather than mass-renaming wire APIs. |
| Main desktop / PWA icons | IMPLEMENTED | StartupBot assets are selected by builder, main, index and webmanifest. Legacy packaged PNG/ICO/ICNS/SVG entry points now select the same supplied logo. |
| README banner and installer links | CORRECTED | Supplied StartupBot logo replaces the upstream hero; the download table no longer advertises upstream installers. |
| Localized strings | INCOMPLETE | Locale packs still contain upstream product and Cloud names, including en.json and vi.json. Some strings are visible through t(); they require a reviewed overlay or placeholder conversion with locale and behavior tests. |
| Agent avatars and mascot rendering | NEEDS RIGHTS / REPLACEMENT AUDIT | CursorAvatar, CarvedAvatar, mascot body assets and old icon source files remain. Do not infer trademark clearance from the core source license. Preserve agent customization and motion when replacing restricted artwork. |
| Documentation and marketing | INCOMPLETE | README and upstream documentation retain additional product/service references and historical screenshots. Distinguish attribution and references from StartupBot claims; do not invent download, sponsorship or Cloud availability. |
| Notices and source attribution | RETAIN | LICENSE, NOTICE, LICENSING.md and third-party notices must remain. Their upstream names are attribution, not StartupBot product branding. |
| Logo provenance | OWNER ATTESTATION, 2026-11-19 | The project owner confirmed they created the robot image using ChatGPT and authorize its use in StartupBot installers and derived icons. The source is `branding/startupbot-original.png`, SHA-256 `50cbd625f00cebbd62a565be45897b1ef0f365a2b12472d298e42faf840bc310`. |
| Enterprise history | RELEASE BLOCKER | The current tree excludes Enterprise; historical access remains a separate distribution issue. No history rewrite was performed. |

Branding is not 100% complete. A green code CI or ready-for-review PR does not remove these release gates. No public release, production website deployment or signing/notarization was performed.


## Internal desktop follow-up — 2026-11-18


Scope: `build/startupbot-internal-desktop-20261118`, based on merged main
`cd139d78c98c74797c1b07c9f0476f64664199d5`. This is an internal test build;
no public release, upstream updater, website deployment or commercial clearance.

| Surface | Change | Evidence / limitation |
| --- | --- | --- |
| Installer, Dock, taskbar, splash, PWA | StartupBot identity, owner-supplied robot, rounded tile with transparent outer corners, correctly sized ICNS/ICO/PNG | Native icon container tests and actual arm64 packaged launch |
| Helper sidebar, chat header, composer, introduction | StartupBot factory helper and robot avatar | Real packaged renderer onboarding and helper screenshot in smoke artifact |
| Existing factory helper | Rename only marked legacy factory aliases; preserve identity, transcripts, model, instructions, access and uploaded avatar | Default-bot regression fixtures cover restart, collisions and custom names |
| Product copy and agent instructions | StartupBot in UI, server messages, prompts, companion pages and bundled skills | AST literal guard, including escaped newlines; user text is never rewritten |
| Localization | Product name updated in all 16 existing catalogs; keys and placeholders retained | Locale validation; hashes refreshed only for the 146 changed English branding keys and already-current translations |
| Attribution and compatibility | LICENSE/NOTICE, author, synchronization markers, wire headers, legacy error mapping and upstream OSS dependency source remain | Bounded guard exceptions, not product branding |
| Independent services | StartupBot update source stays disabled; fork help/announcement links; no inherited PostHog project; unapproved Boat offer inactive | Configuration and telemetry regression tests |
| Personalization | User images and non-default geometric avatar choices remain | Avatar rendering tests; no replacement of personal chat text |

Local verification before the branding commit: lint, typecheck, production UI,
server and companion builds passed. Branding/package gates: 29 tests passed.
The new arm64 app passed actual packaged onboarding, helper branding, fake-engine
agent/chat, OS-backed credential-file persistence, isolated data and unauthenticated
mutation denial. The first broad Electron run exposed stale branding assertions;
these were corrected without changing access checks. Broader changed-file tests
and fresh Windows/macOS workflow results are reported separately by exact SHA.

The fixture does not exercise a paid model or manipulate the user's real desktop.
Native iOS/Android source audit/build is separate; no native mobile completion is
claimed here. Existing copyright/trademark/distribution gaps remain in LICENSE_GAP.md.

HPKE v1 keeps its original domain separator, pinned by both an exact-value
regression and the independent Apple CryptoKit ciphertext test. Packaging gates
run credential-envelope compatibility tests before building installers.

## Follow-up on the commercial license review

The earlier table is a historical snapshot. The following findings supersede its rows about display names, artwork and distribution metadata.

- Upstream identifies its names and mascot as marks in [LICENSING.md](https://github.com/milind-soni/OpenMausBot/blob/571c8cf2bbdb72f4e283d05080562d521ce77cb2/LICENSING.md). Apache 2.0 section 6 reserves trademark rights while allowing customary descriptions of origin and reproduction of NOTICE. Preserve copyright, authorship, required notices and accurate statements of origin.
- StartupBot uses owner-provided robot art. The gradient catalog uses the local launch pod outline and expression geometry. The twenty seasonal IDs now select original helmet drawings with independent silhouettes, accessories and visor geometry. The generic renderer, path algorithms and wire IDs remain under their existing licenses. Older release packages may still contain the previous seasonal drawings. Review each release independently.
- The artwork register records source commits, original paths, Git object IDs and SHA-256 for upstream visuals, store screenshots, avatar definitions and excluded provider logos. Source and unpacked artifact checks block exact copies even under new paths. Re-encoded graphics, bundled vector data and lookalike imagery still need visual review. Keep the register outside the commercial payload.
- Localized display strings and distribution assets have automated checks. The README uses StartupBot for its avatars. The upstream sponsorship pointer was removed. The private connector description names StartupBot. The existing connector package identifier, CLI, service records, Chrome extension identity, cache ownership signatures, old storage locations and wire-protocol names support compatibility or identify the other product.
- Control-plane mail defaults to StartupBot. The optional pilot handoff requires an explicitly configured account origin. An unconfigured or upstream account service fails closed. Confirm the operated HTTPS account origin before deploying that Worker.
- Review account communications, installers, desktop icons, web previews and native store submissions again against the exact release. Passing these checks does not establish registered trademark rights, exclusive ownership of generated artwork or approval for commercial distribution.

### Orange helper artwork

The owner requested a distinct robot mascot for StartupBot. The built-in image generator produced the transparent master in `branding/startupbot-mascot.png` on 2026-12-18 using the previous StartupBot robot tile as the only visual reference. The tangerine shell, mint wink, raised hand and yellow star antenna distinguish the helper from the official launcher. No upstream imagery was supplied to the generator. The master SHA-256 is `43dac864d40aea6f6aa6b7036be66fc2b39c35222f212f6ed3286a5296918634`. Run `node scripts/build-startupbot-mascot.mjs` to generate the web, desktop and native avatar resources. Preserve the existing app icons and user-selected avatars. The owner's prior attestation concerns the reference. This record makes no assertion of exclusivity, trademark registration or commercial clearance for the new illustration.

## Animal gallery, 18 December 2026

The gallery adds 132 transparent full-body animal illustrations for bot profiles. Each featured animal has three illustrated variants. New bots receive a random choice from a language-specific set with a cat or a rabbit. The remaining 87 species have 93 variants. The gallery does not replace the application icon or any copyright attribution.

Nine new sheets were generated with OpenAI image generation for StartupBot. The project owner requested an animal family inspired by the StartupBot robot. No upstream mascot, upstream logo or downloaded stock image was supplied as an input for these tiles. The internal evidence bundle records prompts and extraction coordinates. A build uses only the local 240 by 240 PNGs and metadata. The compliance policy records each output digest, source sheet number and crop rectangle in pixels.

| Sheet | SHA-256 of the generated source PNG |
| --- | --- |
| 1 | `66391a821d1a41660fe5def108220bec88f50d9bd2153da57bdc9fec5978eab4` |
| 2 | `55437f11ae99207ffc9aa74d8255a9a463ae9eae8398b0e42f4c59110246be2c` |
| 3 | `b87900a46c1531a1fe972c6c26cca55f19210ad25051e58a734cf1cd9823e04c` |
| 4 | `d3669e995d2782d0d8da6e268f6d2142a278f4282a48f9e23e4abf2c2b691099` |
| 5 | `b5490a252faa2aa01c542a95db17ef29e87ae453a128eac5591a8ee7460c8b3d` |
| 6 | `4348153b5c7ca9cef32e4bebec6d2da7e2aeb6711f7393928067da25f19e0f9a` |
| 7 | `676fbf8d5c93cc390b2a0fe3f00abfb4d93a500074f716c36959d296cbb7ff38` |
| 8 | `cbda50d32a9b36b1cc41c7e83d04b6520b62f0b3b9a959f7d696dcd9b3c0265f` |
| 9 | `7588149b744f11869a6a175a62b540ed44d3a3ae0f3d7fcb6555fac72bbf2292` |

These records support technical provenance. They do not establish exclusive rights, trademark clearance or authorization to distribute a release. Preserve the upstream license and notices. Uploaded images remain separate from bundled assets.

### Localized animal search

The gallery uses 100 species with three options each. It displays the 132 original illustrations above and applies a hue rotation to the base illustration for the other 168 options. These transformations happen at display time. The bot profile stores a stable selection identifier. It does not need a regenerated image when the UI language changes.

The shared dictionary covers the 69 language identifiers in the localization registry. The app still controls which complete interface packs are available. Labels, alternate search terms and the six gallery controls are stored locally. The gallery does not send queries to a translation service.

The starting vocabulary included data from [Unicode CLDR](https://cldr.unicode.org/) via cldr-annotations-full 49.0.0 and [Wikidata structured labels](https://www.wikidata.org/wiki/Wikidata:Licensing) under CC0. The names and search aliases were edited and supplemented for this gallery. The [Unicode license](https://www.unicode.org/license.txt) for the data is included unchanged in public/animals/UNICODE-LICENSE.txt and must accompany copies of the dictionary. No Unicode standards text or external artwork is included. The licensing review records the hashes in compliance/policy.json. Automated language checks verify retrieval. A model reviewed the wording across all 69 languages. Regional terms and loanwords have not received native-speaker certification.
