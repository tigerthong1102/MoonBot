# Application comparison for v0.1.201

Filtered upstream `52116a9ba` and candidate `6a4b8847b` both accepted a chat message over loopback HTTP, produced a synthetic assistant reply, and returned an idle transcript containing the original user text. Each side passed 114 assertions in six byte-identical React DOM suites covering streaming Markdown, block copy controls, pinned panels, and validation feedback. [Original application and component results](application-smoke.json)

The initial three fresh-process runs per side gave median server startup of 2.498 s upstream and 2.642 s on the candidate. Median submit-to-settled reply was 216.2 ms and 302.5 ms, respectively. Startup includes readiness polling and initialization of the first bot. Separate paired trials below used the same fake provider executable, its dependencies, fresh configuration directories, and a real server event stream.

| Median milliseconds | Upstream, first | Candidate, first | Upstream, subsequent | Candidate, subsequent |
| --- | ---: | ---: | ---: | ---: |
| Immediate scripted reply, first assistant text received over SSE | 259.1 | 329.9 | 46.3 | 52.5 |
| Immediate scripted reply, API read confirming idle | 262.4 | 342.7 | 52.5 | 59.1 |
| Server trace, whole turn setup | 63.5 | 100 | 15 | 26 |
| Server trace, driver before turn start | 21.5 | 82 | 2 | 2 |
| Streamed scripted reply, first assistant text received over SSE | 241.6 | 366.7 | 71.0 | 86.2 |

Each workload used eight alternating fresh-process pairs, with one initial conversation turn and two subsequent turns on the same thread per process. The phase recorder classified first turns as cold and subsequent turns as warm. A separate longer response emitted eight characters per 15 ms. On both sides all eight cancellation requests after the first text event returned HTTP 200, produced an interrupted completion, and left the bot idle. A subsequent read after the full scripted duration confirmed that the canceled reply never appeared in full. Median time from receiving the first text to receiving the interrupted completion was 17.6 ms upstream and 17.3 ms on the candidate. [Immediate-response traces](application-immediate.json) · [Streaming and cancellation traces](application-phases.json)

CPU sampling of four other pairs identified two distinct costs. The candidate imports the operator-selected Claude SDK on first use. The same-thread driver phase was 2 ms on both sides. The candidate also spent CPU reading and verifying files throughout the skill library while determining which saved workflows were available. The profile includes time in `loadClaudeSdk`, `readNoFollow`, `skillFolderDigest` and `readSkillLibraryIndexState`. Sampling counts depend on host scheduling. [CPU caller samples](application-cpu.json)

Commit `8a7ac3802` narrows the listing to approved entries tagged as workflows before verifying their content. It verifies the bytes of all returned workflows. A regression test changes the file in place while preserving length and modification time and confirms that it disappears from the listing. Comparing this single code change with its parent `c88a3a836` over eight pairs reduced the median synchronous setup phase from 56 to 15 ms on first turns and from 13.5 to 2.5 ms on subsequent turns. Median whole setup decreased from 108 to 74.5 ms and from 31 to 20 ms, respectively. Whole-operation idle observations varied widely across pairs under shared load. SDK loading still occurs on first authorized use. [Isolated workflow change comparison](application-workflow-fix.json)

The tests used an 8-core M1 Pro with 16 GiB, Darwin 25.6 and Node 26.4. Source servers shared the locally installed candidate dependency versions. The reference has a neutral temporary avatar catalog to satisfy imports for excluded artwork. Startup and chat records measure source processes on a shared host. Renderer fixtures run in happy-dom. Live model inference, first painted pixels, mobile network latency, physical devices and packaged desktop launch are outside these measurements.

## Reproduction

Run from the product checkout with its Node dependencies installed.

```sh
node scripts/upstream-sync/reference/application-smoke.mjs 6a4b8847b /tmp/startupbot-smoke.json
node scripts/upstream-sync/reference/application-smoke.mjs 6a4b8847b /tmp/startupbot-immediate.json --immediate
node scripts/upstream-sync/reference/application-smoke.mjs 6a4b8847b /tmp/startupbot-stream.json --phases
node scripts/upstream-sync/reference/application-smoke.mjs 6a4b8847b /tmp/startupbot-cpu.json --cpu
node scripts/upstream-sync/reference/application-smoke.mjs 8a7ac3802 /tmp/startupbot-workflow.json --immediate c88a3a836
```

Three later paired trials at `a49bdf0b1` sampled the server process on a shared M1 Pro. After one idle second, median RSS was 391,024 KiB upstream and 410,800 KiB on StartupBot. Each fresh server accepted 16 routines scheduled for the following day. Across the three trials the median of the per-trial median times to create one routine was 20.76 ms upstream and 24.84 ms on StartupBot. Reading the resulting list took 3.86 ms and 3.27 ms respectively. No routine ran and no model was called. These RSS samples cover the server PID at three points. [Raw CPU, RSS and HTTP samples](resources-a49.json)

```sh
node scripts/upstream-sync/reference/application-smoke.mjs a49bdf0b1 /tmp/routine-resources.json --resources
```

At `633545011`, each application accepted a generated 1,049,823-byte PNG through the attachment upload endpoint and streamed the identical bytes back on each of three fresh launches. Median upload, time to first response chunk, and complete download were 8.2, 5.5 and 7.7 ms on the filtered vendor and 9.4, 5.3 and 8.6 ms on StartupBot. These measurements cover local loopback traffic. [Attachment samples and fixture digest](attachments-633.json)

```sh
node scripts/upstream-sync/reference/application-smoke.mjs "$candidate" /tmp/attachments.json --attachments
```

At `33f59b2c1`, eight alternating pairs reached server readiness in a median 2.622 s for the vendor and 2.932 s for StartupBot. First assistant text over SSE took 224.0 and 280.5 ms respectively on first turns, and 36.7 and 39.1 ms on subsequent turns. All 48 turns used the same scripted provider. [Paired samples and host details](application-immediate-33f59.json)

At product commit `ebf7e0189`, all 48 scripted turns completed without a retry. Across eight alternating pairs, median readiness was 2,496 ms for the filtered vendor and 2,801 ms for StartupBot. Median time to first text over SSE was 217.4 ms and 270.3 ms respectively on the first turn, then 33.7 ms and 36.9 ms on subsequent turns. The median within-pair differences were 306.4 ms, 55.7 ms and 2.5 ms. Earlier measurements at `33f59b2c1` gave within-pair differences of 307.9 ms, 58.8 ms and 1.4 ms. Both runs used the same scripted provider and runtime on a shared host. [Trials, workload, machine and dependency versions](application-immediate-ebf7e0189.json)

At `28c2bdf94`, all 48 scripted turns completed with `end_turn`. The median startup time was 2,489 ms on the vendor and 2,798 ms on StartupBot. First assistant text took 215.3 ms and 275.4 ms respectively on the first turn, then 33.0 ms and 37.6 ms on subsequent turns. The eight alternating pairs used fresh homes on the same M1 Pro. These timings measure local application overhead with a scripted provider. [Paired samples and host details](application-immediate-28c2bdf94.json)

## Catalog import and first chat in a new workspace

On a fresh product home, a startup CPU profile attributed 421 sampled milliseconds to catalog installation, including 155 ms in the text scanner. At `c125e9931`, the scanner checks each base64 character run once. Across eight alternating fresh-process pairs, median scan time over 528 catalog text files fell from 186.5 to 33.1 ms. The before range was 171.2–213.0 ms and the after range was 29.3–44.7 ms. Both versions returned identical ordered warnings for every catalog file. Separate tests cover positive detections, padding, CRLF wrapping, the alphabet and threshold boundaries.

On the first chat in a fresh workspace, a filesystem trace found two durable saves of empty skill-link lists. At `d3838e8c1`, a missing list represents an empty set. Existing lists still clear atomically when links are revoked. In 24 alternating pairs, saving the initial bot and task link sets together took a median 11.378 ms before and 0.022 ms after. The full-server trace recorded two registry fsyncs before and zero after. Across eight pairs the median workspace setup phase fell from 30.5 to 23.5 ms. The end-to-end first-text measurement did not show a repeatable improvement.

| Source-server comparison, medians in ms | Readiness | First assistant text | Subsequent assistant text |
| --- | ---: | ---: | ---: |
| Parent of scan change → scan change | 4087.5 → 3327.7 | 318.6 → 326.1 | 44.5 → 52.8 |
| Filtered vendor → scan change | 2800.2 → 2959.1 | 253.9 → 304.6 | 43.5 → 54.1 |
| Parent of link change → link change | 7468.8 → 5517.8 | 434.7 → 490.1 | 68.8 → 77.6 |
| Filtered vendor → both changes | 2972.3 → 3274.6 | 264.6 → 337.3 | 46.4 → 50.7 |

Each row used eight alternating pairs of fresh homes and loopback servers. All 192 scripted turns completed without retries. The shared eight-core host's one-minute load average ranged from 9.9 to 38.6 at trial boundaries. The direct measurements isolate the work removed by each change more precisely than the end-to-end timing differences. In the final comparison first-turn driver setup took a median 22.0 ms on the vendor and 85.5 ms on the product. StartupBot imports the operator-selected Claude Agent SDK on its first authorized use. This workload covers server readiness and application events with a scripted CLI. [Individual timings, profile totals, versions and host conditions](application-catalog-and-links.json)

Run the application comparisons from the product checkout. To reproduce the scan measurement, use the same catalog checkout and run each scanner in its own Node process.

```sh
node scripts/upstream-sync/reference/application-smoke.mjs c125e9931 /tmp/scan-isolated.json --immediate d035b5d01
node scripts/upstream-sync/reference/application-smoke.mjs c125e9931 /tmp/scan-vendor.json --immediate
node scripts/upstream-sync/reference/application-smoke.mjs d3838e8c1 /tmp/links-isolated.json --immediate 50747123d
node scripts/upstream-sync/reference/application-smoke.mjs d3838e8c1 /tmp/links-vendor.json --immediate

scan_dir=$(mktemp -d)
git show d035b5d01:shared/skill-md.ts > "$scan_dir/before.mts"
git show c125e9931:shared/skill-md.ts > "$scan_dir/after.mts"
node scripts/upstream-sync/reference/catalog-scan.mjs "$scan_dir/before.mts"
node scripts/upstream-sync/reference/catalog-scan.mjs "$scan_dir/after.mts"
```
