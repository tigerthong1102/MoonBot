# Source for native runtime components

The components included in a StartupBot package depend on the platform. The links below identify their upstream sources and build information.

- resvg-js 2.6.2 is distributed under MPL-2.0. StartupBot selects the upstream module for the target platform. The [source archive for v2.6.2](https://github.com/thx/resvg-js/archive/9ca058462ac529120c8cc84ddcd6fef644cc5406.tar.gz) includes the Rust source, dependency declarations in `Cargo.toml`, the JavaScript lockfile `yarn.lock` and the MPL license. Upstream omits `Cargo.lock` from this archive. The exact Rust dependency versions used in prebuilt modules cannot be inferred from the manifest alone.
- DuckDB 1.5.6 and its Node API 1.5.6-r.1 use the MIT license. Each staged Node package includes its upstream license. [DuckDB](https://github.com/duckdb/duckdb/tree/v1.5.6), [Node bindings](https://github.com/duckdb/duckdb-node-neo/tree/v1.5.6-r.1)
- The 1Password 0.5.0 JavaScript SDK and WebAssembly core use the MIT license. The complete text accompanies the desktop and container distributions. [SDK source](https://github.com/1Password/onepassword-sdk-js)
- The desktop shell uses Electron 43.8.13. Electron's MIT license and Chromium's generated component credits accompany the desktop app. [Electron release and source](https://github.com/electron/electron/releases/tag/v43.8.13), [Chromium source](https://chromium.googlesource.com/chromium/src/)
- The macOS speech helper is compiled from the StartupBot Swift sources and links to the Apple frameworks installed on the operating system. The helper contains no speech model or Apple framework copies.
- The server and Cloud home Docker images use the Debian Chromium package for their target architecture. Its package copyright file is at `/usr/share/doc/chromium/copyright`. The installed version is reported by `dpkg-query -W chromium`. [Corresponding Debian source releases](https://sources.debian.org/src/chromium/)
