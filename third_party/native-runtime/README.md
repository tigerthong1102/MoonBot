# Source for native runtime components

StartupBot packages include the following separately licensed components. Their corresponding source is available at the listed upstream locations.

- resvg-js 2.6.2 is distributed under MPL-2.0. The archive contains the corresponding source, Cargo lockfile and references for its Rust dependencies. StartupBot stages the upstream modules and selects the matching platform slice. [Source archive](https://github.com/thx/resvg-js/archive/refs/tags/v2.6.2.tar.gz)
- DuckDB 1.5.6 and its Node API 1.5.6-r.1 use the MIT license. Each staged Node package includes its upstream license. [DuckDB](https://github.com/duckdb/duckdb/tree/v1.5.6), [Node bindings](https://github.com/duckdb/duckdb-node-neo/tree/v1.5.6-r.1)
- The 1Password 0.5.0 JavaScript SDK and WebAssembly core use the MIT license. The complete text accompanies the desktop and container distributions. [SDK source](https://github.com/1Password/onepassword-sdk-js)
- The desktop shell uses Electron 43.8.13. Electron's MIT license and Chromium's generated component credits accompany the desktop app. [Electron release and source](https://github.com/electron/electron/releases/tag/v43.8.13), [Chromium source](https://chromium.googlesource.com/chromium/src/)
- The macOS speech helper is compiled from the StartupBot Swift sources and links to the Apple frameworks installed on the operating system. The helper contains no speech model or Apple framework copies.
- The server and Cloud home Docker images use the Debian Chromium package for their target architecture. Its package copyright file is at `/usr/share/doc/chromium/copyright`. The installed version is reported by `dpkg-query -W chromium`. [Corresponding Debian source releases](https://sources.debian.org/src/chromium/)
