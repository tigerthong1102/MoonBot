# Composer dictation with TinyASR

The chat and Inbox microphone uses a local TinyASR session on macOS, Windows, iOS and Android. A paired desktop companion uses TinyASR when the interface is served locally. Turn-taking calls, voice messages, meeting transcription, speech synthesis, workspaces served from a remote origin, the public browser client and Linux keep their existing paths. A saved explicit ElevenLabs Scribe listening choice takes precedence on desktop. The TinyASR switch is in desktop voice services, iOS settings and the Chat section of Android settings for both paired and mobile-only accounts. Turning it off selects the previous path for the next session.

## Spoken language

The language picker beside the TinyASR switch works independently of the interface language. Desktop defaults to the app language. The phones use their system language preferences. A choice is local to the device and takes effect on the next recording. Selecting the app or system default clears the override.

The pinned upstream demo exposes 94 distinct decoder choices in 37 model packs, including scripts and regional variants. Bengali uses the dedicated pack. The historical en-fa file adds no language choice to the upstream menu. All 69 interface locales still work through the same microphone control. Twelve have no TinyASR model at this revision. They appear at the end of the picker with the system provider name and use the previous recognizer. This gives 106 choices in addition to the automatic setting. Actual availability depends on the provider, language packs, device permissions and network.

A manual choice uses the native helper for fallback, even with a Fish or DeepSeek key saved. The automatic setting retains the previous provider selection. On initialization failure the native recognizer receives the selected locale where supported. Some output modes only exist in TinyASR. The system fallback uses ar-AE for Gulf Arabic, ar-LB for Levantine Arabic, uz-UZ for mixed Latin Uzbek and Russian, and ja-JP for kana styles. It may produce a different writing style. For explicit choices, the Windows helper requires the requested locale to avoid switching scripts. The automatic setting retains the usual platform preferences.

## Audio and fallback

The Inbox client handles preparation and capture separately. New bridges send a preparing event and then a listening event for the current draft. A slow first download gets a separate two-minute startup limit. The usual one-minute capture limit starts when listening begins. An early stop still cancels preparation. The updated hosted Inbox client is required for this timing change. Phase events carry the session in `phaseFor` and omit the transcript identifier `id`. Older pages ignore them and retain the original timeout without modifying the draft. TinyASR itself requires no new Inbox service or account. Keep pilot and production origins separate.

The first use downloads the language pack directly from the pinned TinyASR repository. This reveals the IP address and pack name to the download host. The apps verify its byte length and SHA-256 digest before use. No credentials, chat messages, contact lists or microphone bytes are included in the download. Packs are kept in the browser origin's Cache Storage on desktop and the app cache on mobile. Clearing the cache, changing origin or switching to a new model can require downloading again.

A worker handles PCM on desktop. Mobile capture uses AVAudioEngine or AudioRecord and passes 16 kHz mono samples to a dedicated WebKit or Android WebView instance with only bundled JavaScript and WebAssembly. No external page is loaded. Vietnamese uses a short fixed vocabulary hint for product names. A session uses one model and one language. Code switching, names and numbers can still be inaccurate.

If a pack is missing or the runtime fails to initialize, the same request can use the previous recognizer. That recognizer can use the network according to the device and user settings. The TinyASR preference is therefore not an offline-only guarantee. Once capture starts there is no automatic replay to a provider. Finish drains the local recognizer. Cancelling, editing or leaving a draft discards late results.

## Provenance and review

The package contains unmodified TinyASR WebAssembly and Silero VAD from revision [c2e03f26](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84). See [the credits](../../public/tinyasr/NOTICE.txt), [Apache 2.0](../../public/tinyasr/Apache-2.0.txt), [Silero MIT](../../public/tinyasr/Silero-MIT.txt) and [the model catalog](../../public/tinyasr/tinyasr-catalog.json). The model files are obtained on demand. The original Silero file is models/silero_vad.onnx.gz. The packaged filename is vad.bin. The application adapters are separate from those upstream files.

Review the exact runtime, VAD, language pack digests, notices and packaging changes under the repository distribution controls before merging. Confirm all three notice files are in the desktop UI resources, iOS tinyasr folder and Android assets before release.

## Refresh language support

Run `node scripts/update-tinyasr.mjs --check` on a development machine to compare the pinned menu with the upstream HEAD. It reports the commit, changes and model files outside the menu. A change exits nonzero for review. To reproduce an existing snapshot, append the full commit ID. The app itself never tracks HEAD.

After reviewing the commit, run `node scripts/update-tinyasr.mjs --write FULL_COMMIT_ID` with Node 24. Supply a directory of compressed model files as the final argument to avoid downloading them again. The tool checks each model against its pinned Git blob and generates the lengths, SHA-256 values and picker labels for the shared catalog. It also updates the revision in the notice. A new simple language code normally needs no client change. The generator derives the remaining system-only entries from the app locale registry. If upstream adds a matching model, saved selections with that ID use it automatically on the next app update.

Stop for any changed runtime, VAD, license, ambiguous mapping, unrecognized variant or removed choice. Review the exact input changes, update the locale tests and route aliases as needed, and follow the separate policy review for any changed protected inputs. Repeat the tests below, including an audio sample for each new decoder and a forced missing-pack fallback. Do not distribute a model or executable based on the catalog check alone.

## Reproduction

Run the focused tests in a clean checkout with locked dependencies.

```sh
node --test electron/tinyasr.node-test.mjs electron/speech-transcript.node-test.mjs
pnpm exec vitest run src/lib/tiny-dictation.test.ts src/components/Composer.dictation.test.ts src/lib/use-composer-dictation.fish.test.ts src/lib/speech.test.ts src/components/VoiceHearingSetting.test.ts --maxWorkers=1
(cd android && ./gradlew :app:testDebugUnitTest --tests '*SpeechDictationTest')
```

Use a separate fixture profile on each platform. Exercise first use, a warm offline start, a failed download, a corrupt cache, a missing language, cancelling during download, permission denial, rapid stop and restart, Inbox and switching conversations. Verify that the draft survives, no extra words appear after sending, the microphone stops and no transcript is automatically sent. On a fresh phone, grant microphone permission in regular chat, paid chat and Inbox. Verify one session starts only after the original draft regains focus. On Android, if a direct or paid chat takes more than three seconds to regain focus or verify access after the permission result, tap the microphone again. Check denial, a changed account or plan, revocation, backgrounding and Bluetooth input. Cancel before permission dispatch and check that no late prompt appears.

Run the repository verification checks before pushing a change to the catalog, adapters or these recipes.

```sh
pnpm exec vitest run scripts/testing/verification-docs.test.ts
node scripts/ci-discovery.mjs
```

Test local file fixtures separately from physical microphone latency.

Use the [Google FLEURS](https://huggingface.co/datasets/google/fleurs) test recordings in their corresponding locales. Test the two Chinese writing systems with the same Mandarin audio. Check script conversions before comparing character error rates. For Sinhala use [OpenSLR 52](https://www.openslr.org/52/). Keep recordings out of the repository. A successful route check alone cannot demonstrate transcription accuracy. Check Vietnamese names embedded in real sentences, including GitHub, StartupBot, Telegram, Zoom, Zalo and ChatGPT. Compare the transcript against the spoken name, amount, date and negation before relying on any instruction.
