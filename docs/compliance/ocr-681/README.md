# Local OCR dependency review for MoonBot #681

Pending independent approval. No clearance for distribution.

Source commit `be558c35af63f69c0e637f76efb1097f3557533c`

## Changed inputs

| Path | SHA-256 |
| --- | --- |
| package.json | `ac70666e42fc5e2cb7f0d84495b309f35ac4c891aedc214de2bc25f7349ddbbb` |
| pnpm-lock.yaml | `694ba311b32a483ba4c6e292fef86a17ee843e16cbc5d254f893d690026f7a83` |
| third_party/bundle-licenses/README.md | `48b2266a737c06c4e8260c9bf142c04767a273d60fdc98ae2a7efe28fd3a013d` |
| third_party/bundle-licenses/tesseract-data-1.0.0.txt | `3ae6a582713143c94a63fc3d89dc7be563bf15c6e435bf56f81fefa040c52ffc` |

## Registry packages

The SHA-512 digest of each downloaded archive matched the corresponding lockfile entry. The declarations below come from package metadata. An archive match does not establish distribution rights.

| Package | Declared license | Notice files | Binary or data files |
| --- | --- | ---: | ---: |
| [@tesseract.js-data/eng@1.0.0](https://registry.npmjs.org/@tesseract.js-data/eng/-/eng-1.0.0.tgz) | MIT | 0 | 2 |
| [@tesseract.js-data/vie@1.0.0](https://registry.npmjs.org/@tesseract.js-data/vie/-/vie-1.0.0.tgz) | MIT | 0 | 2 |
| [bmp-js@0.1.0](https://registry.npmjs.org/bmp-js/-/bmp-js-0.1.0.tgz) | MIT | 1 | 0 |
| [idb-keyval@6.3.0](https://registry.npmjs.org/idb-keyval/-/idb-keyval-6.3.0.tgz) | Apache-2.0 | 0 | 0 |
| [is-url@1.2.4](https://registry.npmjs.org/is-url/-/is-url-1.2.4.tgz) | MIT | 1 | 0 |
| [node-fetch@2.7.0](https://registry.npmjs.org/node-fetch/-/node-fetch-2.7.0.tgz) | MIT | 1 | 0 |
| [opencollective-postinstall@2.0.3](https://registry.npmjs.org/opencollective-postinstall/-/opencollective-postinstall-2.0.3.tgz) | MIT | 1 | 0 |
| [regenerator-runtime@0.13.11](https://registry.npmjs.org/regenerator-runtime/-/regenerator-runtime-0.13.11.tgz) | MIT | 1 | 0 |
| [tesseract.js-core@7.0.0](https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-7.0.0.tgz) | Apache-2.0 | 1 | 12 |
| [tesseract.js@7.0.0](https://registry.npmjs.org/tesseract.js/-/tesseract.js-7.0.0.tgz) | Apache-2.0 | 3 | 0 |
| [tr46@0.0.3](https://registry.npmjs.org/tr46/-/tr46-0.0.3.tgz) | MIT | 0 | 0 |
| [wasm-feature-detect@1.10.1](https://registry.npmjs.org/wasm-feature-detect/-/wasm-feature-detect-1.10.1.tgz) | Apache-2.0 | 1 | 0 |
| [webidl-conversions@3.0.1](https://registry.npmjs.org/webidl-conversions/-/webidl-conversions-3.0.1.tgz) | BSD-2-Clause | 1 | 0 |
| [whatwg-url@5.0.0](https://registry.npmjs.org/whatwg-url/-/whatwg-url-5.0.0.tgz) | MIT | 1 | 0 |
| [zlibjs@0.3.1](https://registry.npmjs.org/zlibjs/-/zlibjs-0.3.1.tgz) | MIT | 1 | 0 |

## Questions for the reviewer

- Check the MIT package attribution and upstream training-data terms for the two language packs against the supplemental notices.
- Check the bundled Tesseract browser worker, LSTM WebAssembly core, all redistributed dependencies and their notices. Pay particular attention to packages without standalone license files.
- Verify that the optional opencollective-postinstall hook is not needed in the build or shipped product.
- Review the exact four file hashes before any policy change. Keep the previous product notices and distribution requirements in effect.

## Reproduce the checks

The [archive inventory](archives.json) records the npm integrity string, declared license, install hooks, binary paths and SHA-256 digests of notice files found in each package. Archive contents may differ from the subset actually shipped. The postinstall hook is declared in the package metadata and its command tolerates failure.

1. Inspect the change introduced in commit `34be4d4f35` on #681. Hash the contents at the full source revision above with `git show REVISION:PATH | shasum -a 256`. If the four inputs change, repeat review before use.
2. Download each inventory URL as data without installing packages. Compare the Base64 SHA-512 digest against both the inventory and the lockfile at the source revision. Inspect the package manifests, license texts, data provenance and build output separately.
3. The proposed policy changes replace only the two manifest pins and add the two notice inputs. An independent reviewer must decide whether all four may enter the product. Keep #681 on hold pending that decision. The two manifest pins on main continue to apply until the separate decision lands.
