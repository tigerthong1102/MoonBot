# Desktop chat, quick open and message search

## Renderer `2aa2807ce` after the cancellation and timeout fix

In five alternating English pairs against filtered upstream `52116a9ba`, StartupBot loaded 106,499 fewer cold response-body bytes and made five more asset requests. The first draft took 54.7 ms longer in the median within-pair comparison. First paint arrived 8 ms sooner. Every observation passed cold and warm draft entry, sidebar navigation, palette lookup, message search, opening the matched conversation and the final deep-link target check. [Raw timings, renderer hashes and framebuffer readback](desktop-tasks-2aa.json)

| English desktop measure | StartupBot median | Upstream median | Median within-pair difference |
|---|---:|---:|---:|
| First contentful paint | 200 ms | 224 ms | −8 ms |
| Type a draft on cold load | 519.5 ms | 488.5 ms | +54.7 ms |
| Type a draft after warm reload | 299.9 ms | 274.8 ms | +15.9 ms |
| Switch conversation using the sidebar | 37.25 ms | 34.6 ms | +5.25 ms |
| Open and focus the command palette | 12.8 ms | 11.7 ms | +6.4 ms |
| Find a bot by name and open its transcript | 38.1 ms | 30.1 ms | +7.5 ms |
| Find a message by its text | 207.9 ms | 213.2 ms | −0.3 ms |
| Open the matching conversation | 29.2 ms | 25.5 ms | +2.0 ms |
| Cold asset requests | 113 | 108 | +5 |
| Cold asset response-body bytes | 5,661,158 | 5,767,657 | −106,499 |
| Cold asset transfer bytes | 5,695,058 | 5,800,057 | −104,999 |

Compared across runs with the earlier `c001291a1` English renderer, the current median increased by two requests and 10,004 body bytes. Each side recorded its median byte total in four of five observations. The final cold trace contained zero noVNC requests for StartupBot and one for upstream. A separate paired-session viewer check loaded the noVNC chunk on demand and rendered the expected red pixel from a synthetic 16-pixel-wide RFB framebuffer.

This revision was measured in English on the same desktop-sized macOS Chrome fixture, with a synthetic provider and identity-encoded local assets. The two French pairs below belong to `c001291a1`. An initial Chrome session remained at `about:blank` and yielded no observation. The retry used the same workload with phase logging and a DevTools command timeout. The JSON preserves the successful single-pair smoke separately from all ten observations in `fivePairedEnglish.rawSamples`. To reproduce this revision, use `2aa2807ce` in the first renderer build command below and run the English upstream comparison. [Exact-revision evidence](desktop-tasks-2aa.json)

## Earlier renderer `c001291a1`

Opening chat no longer loads the noVNC desktop-viewer client. In five paired English comparisons against the previous StartupBot production renderer, all five cold chats loaded two fewer assets and 183,143 fewer response-body bytes. First paint and the first accepted draft arrived sooner in four of five pairs. Their median within-pair improvements were 36 ms and 40.6 ms. The absolute cold-draft medians were 423.4 ms for the revised product and 422.5 ms for the previous product. Host load varied between observations. [Raw samples and build hashes](desktop-tasks.json)

| Task | English vs previous StartupBot (5 pairs) | English vs upstream (5 pairs) | French vs upstream (2 pairs) |
|---|---:|---:|---:|
| First contentful paint | −36 ms | +20 ms | −16 ms |
| Type a draft on cold load | −40.6 ms | −1.0 ms | −8.4 ms |
| Type a draft after warm reload | −0.5 ms | −10.7 ms | +8.9 ms |
| Switch conversation using the sidebar | +3.7 ms | +1.7 ms | +7.4 ms |
| Open and focus the command palette | −2.1 ms | +3.0 ms | −0.6 ms |
| Find a bot by name and open its transcript | +1.4 ms | −2.5 ms | +7.7 ms |
| Find a message by its text | +1.4 ms | −4.8 ms | −2.3 ms |
| Open the matching conversation | +1.9 ms | +3.9 ms | +2.7 ms |
| Cold asset requests | −2 | +3 | +3 |
| Cold asset response-body bytes | −183,143 | −116,503 | −68,742 |

Each cell gives the median of chronological pair differences, revised product minus reference. Negative durations indicate a faster product observation. First position alternated. The small English timing differences against upstream varied by task. The two French pairs provide a localized functional check.

The tests used production renderer bundles in a fresh Chrome 158 profile on an Apple M1 Pro Mac at 1440 × 900. Each side used the same local StartupBot verification server and synthetic provider. In 24 observations across the three comparisons, trusted input produced 48 verified drafts. All 48 sidebar switches and 24 bot lookups, message searches and result selections reached the expected transcripts. For all 24 direct links, the last sampled editable composer’s label included the target bot name, and the page contained the expected message text. The check ran for at least 2.2 seconds from the first editable composer. The search timings include the 150 ms product debounce. The English and French app and browser locales used identical English fixture names and queries. The loopback server delivered assets with identity encoding. Measurements cover renderer interaction on this host, excluding packaged Electron startup, other operating systems, physical phones and live provider latency.

The revised renderer fetched zero noVNC chunks during all 12 cold chats. Both references fetched one 181,855-byte chunk in every cold chat. A separate production viewer smoke paired a disposable browser with the local verification server, opened the desktop proxy and loaded the client on demand. Its canvas rendered the expected red pixel from the synthetic 16-pixel-wide RFB framebuffer. [Viewer readback and raw chronological comparisons](desktop-tasks.json)

## Reproduce

From a checkout containing the viewer change, use the existing renderer build procedure and a local Chrome installation. The first command builds the revised product and the eligible filtered upstream reference. The second builds the earlier product against the same dependencies. Set `OMB_CDP_CHROME` if Chrome is outside the harness's default macOS location. [Build prerequisites and filtered-asset substitutions](renderer-latency.md)

```sh
work=$(mktemp -d)
ref=scripts/upstream-sync/reference
node "$ref/application-smoke.mjs" c001291a1 "$work/revised" --build-renderers 52116a9ba
node "$ref/application-smoke.mjs" 80a397004 "$work/before" --build-renderers 52116a9ba
node "$ref/renderer-latency.mjs" --tasks --locale en-US --pairs 5 \
  --candidate "$work/revised/candidate" --reference "$work/before/candidate" --out "$work/product-en.json"
node "$ref/renderer-latency.mjs" --tasks --locale en-US --pairs 5 \
  --candidate "$work/revised/candidate" --reference "$work/revised/reference" --out "$work/upstream-en.json"
node "$ref/renderer-latency.mjs" --tasks --locale fr-FR --pairs 2 \
  --candidate "$work/revised/candidate" --reference "$work/revised/reference" --out "$work/upstream-fr.json"
```

`--tasks` adds the four command-palette timings. `--locale` selects the browser locale and the matching supported app language. Omitting it preserves the host browser locale and the English chat fixture. `--detail` still checks the Vietnamese skill detail separately. Each report contains individual observations under `samples`. The recorded comparison file keeps every observation under `comparisons[].rawSamples` along with the source identifiers, renderer entry hashes and per-side medians.
