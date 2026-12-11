# First chat, conversation switching and skill details

The production renderer at `0e179d5f2` accepted a first draft 65.3 ms sooner in the median of five paired comparisons with the previous StartupBot renderer at `50747123d`. Direct comparisons removed 67 cold asset requests and 1,812,174 response-body bytes. The recording used Chrome on one Mac, with both renderers and the verification server on loopback.

| Renderer comparison | Pairs | First contentful paint | Cold accepted draft | Warm accepted draft | Switch conversation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous StartupBot minus upstream | 7 | +52 ms | +142.2 ms | +141.5 ms | +11.4 ms |
| Revised StartupBot minus upstream | 7 | 0 ms | −8.5 ms | +16.4 ms | −6.1 ms |
| Revised StartupBot minus previous StartupBot | 5 | −56 ms | −65.3 ms | −35.5 ms | −2.6 ms |

Each cell is the median of differences within chronological pairs. First position alternated across pairs. In the revised-versus-upstream series, the absolute medians were 473.6 vs 502.1 ms for cold typing, 244.5 vs 223.7 ms for warm typing, and 30.5 vs 33.1 ms for switching. Each observation’s switching time averages its two directions. Host load changed across the three series. The five directly interleaved pairs give the closest comparison of the build change. [Previous measurements](renderer-latency-50747123d.json) · [Revised measurements and direct comparison](renderer-latency-skill-chunks.json)

## What loaded before typing

| Cold chat asset measure | Previous StartupBot | Revised StartupBot | Eligible upstream |
| --- | ---: | ---: | ---: |
| Completed asset requests, median | 183 | 116 | 111 |
| Asset response bodies, median bytes | 8,991,614 | 7,179,440 | 6,394,593 |
| Chrome Resource Timing transfer, median bytes | 9,046,514 | 7,214,240 | 6,427,893 |
| Same typical asset set, estimated gzip-6 bytes | 2,951,083 | 2,184,896 | 1,994,046 |
| Complete eligible skill documents in fetched chunks | 213 | 0 | 0 |

The server sent these assets with identity encoding. Transfer includes Chrome’s per-resource overhead. The gzip figures come from compressing each observed static file independently. The byte table covers completed requests under `/assets/` when the cold draft was accepted. It excludes the HTTP API, main HTML and assets fetched later.

The previous renderer mixed 53 originals and 160 translations with ordinary chat modules. Matching the complete source text as escaped JavaScript literals found 1,742,679 bytes across 95 fetched chunks. Chrome attributed chunks containing 22 documents (130,661 literal bytes) to the HTML parser, and those containing 191 documents (1,612,018 bytes) to script requests with initiator URL `client`. Mixed chunks include genuine UI code. After the build change, none of the complete documents appeared in cold responses. [Matched source paths and request initiators](renderer-latency-50747123d.json)

Chrome reported the system language as Vietnamese (`vi-VN`), and both products fetched a Vietnamese pack before settling on the configured server language, English. Both HTML entry points also preloaded English. The candidate’s Vietnamese and English responses measured 1,320,656 and 1,054,051 bytes, respectively. Upstream measured 602,420 and 947,800. Together, the locale packs account for 824,487 additional bytes versus upstream. Other assets offset part of that difference. Both products also fetched the same 181,855-byte noVNC module.

## User actions and output checks

All 38 observations opened `/` with two fixture conversations. The harness required the expected transcript, an enabled and unobstructed composer, a trusted pointer click, and readback of the exact typed draft on the next animation frame. It cleared the draft, clicked the second bot in the sidebar, returned to the first, then loaded `/` again with the warm cache and typed again. Each repetition used a new backend data directory, origin, Chrome process and browser profile. Three release notices were marked read to represent a returning user with existing conversations.

All 76 draft checks and 76 sidebar switches succeeded. After clearing origin storage and the HTTP cache, all 38 explicit `/?thread=<second-thread>&bot=<second-bot>` visits reached the requested transcript and ended on the requested bot after the 2.2-second observation window. Chrome recorded zero uncaught exceptions, failed local asset loads or local HTTP error responses in those runs. Upstream attempted a Google favicon request, which the isolated browser blocked.

A separate Vietnamese fixture enabled the chat skill library and read the canonical `dataviz` source from the server. Opening the skill detail fetched exactly its original and Vietnamese modules. The visible text matched all 3,065 UTF-8 bytes of the translation, all 2,717 original bytes after selecting “Xem bản gốc”, and all translated bytes again after selecting “Xem bản dịch”. The fresh chat had fetched zero skill document modules before the detail opened. [Skill-detail readbacks and requested files](renderer-latency-skill-chunks.json)

## Environment and coverage

The host was an Apple M1 Pro with 8 logical CPUs and 16 GiB RAM running macOS 26.7.3 arm64. Chrome 158.0.8127.108 ran headless, with GPU acceleration disabled, at 1440 × 900 and 1× scale. A local production server served the Vite 7.3.8 builds. React was 19.2.8 and Node was 26.4.0. A fixture Claude executable answered the two ordinary API messages that seeded each pair of transcripts before browser timing. OS caches and shared host load varied. The measurements describe this desktop-sized renderer workload and omit Electron launch, wide-area network latency, real provider response time, mobile hardware and other operating systems.

The eligible upstream reference was `52116a9ba`. Its filtered source required neutral replacement body/face shapes, two missing logo images and 18 missing release-announcement images/videos to build. The comparison covers conversation behavior with those substitutes. The full delivered asset tree for the measured revised renderer matched the guarded production build at `0e179d5f2` across all 866 files. [Build and fixture details](renderer-latency-skill-chunks.json)
