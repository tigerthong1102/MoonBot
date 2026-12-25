# Desktop control sources

The Cua SDK 0.84.0 and native Node runtime are bundled on Windows and
macOS. See the accompanying MIT license, Rust credits and Node runtime
notice. Keep the MPL 2.0 terms and source access with copies of the app.

* [SDK and native runtime build inputs](https://github.com/trycua/cua/tree/726aaefa9ac39c8f6323d3f0aad142f61cc09a5e/libs/cua-driver).
  The [build script](https://github.com/trycua/cua/blob/726aaefa9ac39c8f6323d3f0aad142f61cc09a5e/libs/cua-driver/scripts/build-node-runtime.mjs)
  applies the transformations described in node-runtime-NOTICE.md.
  The [npm publishing workflow](https://github.com/trycua/cua/blob/7f9325382e3afa9c5f4b162f4be1f5eb623a191a/.github/workflows/cd-py-cua-driver.yml)
  published tarballs matching the [0.84.0 release](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.84.0).
* [@ubjs/core 0.31.0-3](https://github.com/jhugman/uniffi-bindgen-react-native/tree/49bc59194d183a05855ed4104c18eb92fb465e02/typescript)
  and [@ubjs/node 0.31.0-3](https://github.com/jhugman/uniffi-bindgen-react-native/tree/dcb5c4ab2350d57f6d26f5fa81a99c77ed86d449/runtimes/napi)
  are covered by MPL 2.0. StartupBot bundles the JavaScript and adds
  the staged library override to resolveLibPath after bundling. The
  corresponding editable source with that change is included here as
  resolve-lib.ts.txt under the same license.
* [Driver source for the macOS build](https://github.com/trycua/cua/tree/726aaefa9ac39c8f6323d3f0aad142f61cc09a5e/libs/cua-driver/rust)
  uses the local accessibility changes in macos-saved-steps.patch on macOS.
