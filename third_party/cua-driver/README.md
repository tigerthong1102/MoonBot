<!-- Modified for StartupBot. -->
# Cua Driver redistribution records

These files accompany the exact Cua Driver `0.84.0` Linux x64 runtime bundled by StartupBot. The binary archive omits the license texts, attribution and SBOM. StartupBot supplies these with both executables. The upstream Sigstore bundle is a separate release asset.

## Verified release inputs

- upstream commit: `726aaefa9ac39c8f6323d3f0aad142f61cc09a5e`
- archive: `cua-driver-rs-0.84.0-linux-x86_64-binary.tar.gz`
- Sigstore bundle SHA-256: `2238e6fbc6b87202a4d0a6644be7ddc03322049abe01f8223fc1198fe622b78f`
- archive SHA-256: `bff496daa38840a077e5a08ee7e9e6649838386df5ec9ef17f732b71178b5376`
- driver SHA-256: `2152d54fe9c9a470513c7bcf0927ad9bd749ccca1748dec15511e53e8ff0860a`
- cursor-theme SHA-256: `a548869a90f9f88341e44ee709d168613f2e0fcd762106a7d57b8318757168fb`
- upstream `Cargo.lock` SHA-256: `4b5b94670fdc7fead1cff84ec644a80b370237801ef2b39ffc0dd9b4fb84dc9d`
- embedded Inter `4.001` SHA-256: `29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031`

`THIRD_PARTY_NOTICES.md`, `THIRD_PARTY_LICENSES.html`, and `SBOM.cdx.json` are generated from two root-scoped `cargo-about 0.8.4` JSON reports. Do not feed the virtual workspace's raw `cargo metadata` graph to the generator. Cargo unifies features enabled by unrelated workspace members, which overstates the two release binaries.

## Regenerate the records

The 0.84.0 records were generated with the official [`cargo-about-0.8.4-aarch64-apple-darwin.tar.gz`](https://github.com/EmbarkStudios/cargo-about/releases/download/0.8.4/cargo-about-0.8.4-aarch64-apple-darwin.tar.gz) archive (SHA-256 `d5255ead3ac861a11c785bf19d4f70f16e59ac8b9519c312da61213d3d57351d`). The target filter selects the Linux x64 graph. The upstream checkout must include the whole `libs/cua` workspace. The driver depends on its `cua-agent-setup`, `cua-home` and `cua-telemetry` crates, and Cargo reads every member manifest of that workspace. From the exact upstream checkout's `libs/cua-driver/rust` directory, run these commands.

```bash
cargo-about generate \
  --locked --fail \
  --target x86_64-unknown-linux-gnu \
  --manifest-path crates/cua-driver/Cargo.toml \
  --features portal-input \
  --config /path/to/StartupBot/third_party/cua-driver/about.toml \
  --format json \
  > cua-driver.cargo-about.json

cargo-about generate \
  --locked --fail \
  --target x86_64-unknown-linux-gnu \
  --manifest-path crates/cursor-theme-cli/Cargo.toml \
  --config /path/to/StartupBot/third_party/cua-driver/about.toml \
  --format json \
  > cursor-theme.cargo-about.json

node /path/to/StartupBot/scripts/generate-cua-sbom.mjs \
  cua-driver.cargo-about.json \
  cursor-theme.cargo-about.json \
  Cargo.lock \
  /path/to/StartupBot/third_party/cua-driver
```

The generator fails unless the reports contain 357 registry packages for the driver, 215 for the cursor-theme sidecar and a 362-package union. The final CycloneDX inventory contains those 362 packages, eleven Cua packages (eight driver workspace crates plus `cua-agent-setup`, `cua-home` and `cua-telemetry` 0.33.2 from `libs/cua`), three Wayland protocol definitions and the embedded Inter font. The inventory covers seven MPL-2.0 packages. LGPL-2.1-or-later applies to the protocol inputs in `wayland-protocols-plasma` 0.3.12 and the separately vendored KDE `keystate.xml`. Regeneration is expected to produce a diff for review. No release process accepts new native inputs automatically.

StartupBot ships only the CLI and cursor-theme sidecar. It excludes the Linux SDK `.so`, Node `.node`, ABI header and GNOME helper. It never installs a Shell extension silently.
The app's npm Cua SDK is used by the separate macOS integration and may have a different version; it is not loaded by this Linux CLI-spawn runtime.

`wayland-protocols-plasma` 0.3.12 carries an extra notice. The crate declares MIT, but it compiles Rust bindings from the KDE Plasma Wayland protocol definitions it bundles, and 17 of those 29 files are LGPL-2.1-or-later, including `plasma_window_management`, the one the driver uses. `about.toml` accepts LGPL-2.1-or-later for that crate alone and clarifies it as `MIT AND LGPL-2.1-or-later` from the crate's `LICENSE.txt` and `plasma-wayland-protocols/COPYING.LIB` (both checksum-pinned), so regeneration reproduces the notice. The generator and the package verifier require it.

The generator reads the upstream Rust workspace notices and all three XML files relative to `Cargo.lock`, verifies the pinned digests and preserves the upstream notices verbatim in `THIRD_PARTY_NOTICES.md`. They include credits for other targets. Verify applicable source and relinking obligations separately before distribution.

The `zstd-sys` crate declares MIT or Apache-2.0 for its Rust wrapper. The generated bindings and the bundled C library have separate BSD-3-Clause notices. The C sources explicitly offer BSD as an alternative to GPLv2. The checksum-pinned clarification in `about.toml` retains the two BSD notices.
