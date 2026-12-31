# OpenMausBot agent notes

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

UI changes follow [`DESIGN.md`](DESIGN.md).

## Language labels during upstream sync

Use **简体中文** (Simplified Chinese) and **繁體中文** (Traditional Chinese) in language pickers, search and language instructions. When showing a code next to the label, use `zh-Hans` or `zh-Hant`. Keep saved IDs `zh` and `zh-tw`, script tags, platform codes and aliases unchanged. Country labels and flags belong to regional settings only.

After reconciling upstream, run `python3 -B scripts/l10n/chinese_names.py --write` in the product checkout. Inspect the diff, check any new pickers and English language prompts, then run `pnpm i18n:verify`. Follow [the sync guide](docs/upstream-sync/README.md) for the regression tests.

## Comments

Write a comment only for what the code cannot say:

- a license or attribution notice;
- a fact forced by something outside this code (a vendor, CLI, OS, browser,
  Electron or protocol behaviour), with its version when it has one;
- the doc comment of a public contract: the wire types in `shared/`, the
  driver interface, the preload bridge, `config.json` fields people edit;
- a link to an upstream issue;
- a security invariant or a known open risk.

Do not narrate what the next line does, restate a name, record history ("used
to", "no longer", PR or issue numbers, plan or slice names: git has it), point
at other files, draw banners or leave commented-out code. When our own code
needs a paragraph to explain a surprise, change the code instead: a better
name, a type, an extracted function, one shared helper. A rule ("never X",
"must match Y") belongs in a type, a test or a lint rule. Never suppress a lint
rule that guards correctness; fix the code.

More specific `AGENTS.md` files override this note within their directories.

## StartupBot version PRs

Use one PR per routine product version. Follow [the release procedure](compliance/README.md#routine-version-pr)
and run the version planner on a clean branch from current main. Keep the manifest pins, dependencies,
data format, CI and release approvals unchanged. Require full CI and independent review. Build final
artifacts from the merged commit. Signing, store and public distribution gates still apply.

## MoonBot macOS runners for pull requests

Use standard GitHub-hosted Apple Silicon runners (`macos-26`, `arm64`) for macOS jobs on pull requests, merge groups and their reruns. Keep the architecture and Xcode checks, the full simulator plan, macOS smokes, Linux ARM64 tests and both release architectures. Do not register a personal Mac as a GitHub runner.

Start native QA early on the owner's Apple Silicon MacBook in an isolated checkout with locked dependencies, synthetic data and analytics disabled. Record the exact head and base, toolchain, runtime, results and any differences. For an individually authorized merge, only the owner's existing hosted iOS exception may use complete matching MacBook iOS and macOS results. Investigate failures and require all other checks, reviews and queue approvals.

<!-- startupbot-icon-actions:start -->
## Compact controls across StartupBot

Use familiar icons alone for unambiguous standalone actions throughout desktop, web and mobile, including Copy, Copy all, Close, Done, Edit and Open. Prefer Lucide, SF Symbols and Material icons on their respective platforms. Use the existing localized name for accessibility and desktop tooltips. Preserve keyboard focus, feedback such as a checkmark after copying, and generous hit areas (44 pt on iOS and 48 dp on Android). Verify narrow layouts and long translations.

Keep visible wording when it clarifies the target, outcome or risk, including menu choices, permissions, payments, destructive actions and important states. Never hide arbitrary text globally or turn a status indicator into an apparent action. When editing models, distinguish the bot default from the current conversation and preserve explicit choices for other conversations.

Use the same scalable content size for agent and group names in lists, conversation headers and reports. Emphasize with weight. Keep agent lists name-only except when a qualifier distinguishes duplicate names. Show the actual selected model in model settings, never infer it from a bot title.
<!-- startupbot-icon-actions:end -->
