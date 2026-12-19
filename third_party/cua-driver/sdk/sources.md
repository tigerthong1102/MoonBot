# Desktop control sources

The Cua SDK 0.63.3 and native Node runtime are bundled on Windows and
macOS. See the accompanying MIT license, Rust credits and Node runtime
notice. Keep the MPL 2.0 terms and source access with copies of the app.

* [SDK and native runtime build inputs](https://github.com/trycua/cua/tree/620276c39eaa7c5342e2cedcd8ebfc53ae65cb0f/libs/cua-driver).
  The [build script](https://github.com/trycua/cua/blob/620276c39eaa7c5342e2cedcd8ebfc53ae65cb0f/libs/cua-driver/scripts/build-node-runtime.mjs)
  applies the transformations described in node-runtime-NOTICE.md.
* [@ubjs/core 0.31.0-3](https://github.com/jhugman/uniffi-bindgen-react-native/tree/49bc59194d183a05855ed4104c18eb92fb465e02/typescript)
  and [@ubjs/node 0.31.0-3](https://github.com/jhugman/uniffi-bindgen-react-native/tree/dcb5c4ab2350d57f6d26f5fa81a99c77ed86d449/runtimes/napi)
  are covered by MPL 2.0. StartupBot bundles the JavaScript and adds
  the staged library override to resolveLibPath after bundling. The
  corresponding editable source with that change is included here as
  resolve-lib.ts.txt under the same license.
* [Driver source for the macOS build](https://github.com/trycua/cua/tree/4d37ba81f116c42285254bfcd6c8bc0c784ec8e2/libs/cua-driver/rust)
  uses the local accessibility changes in macos-saved-steps.patch on macOS.
