PDFium WebAssembly is from pdfium-binaries chromium/8193, published
2026-11-30: https://github.com/bblanchon/pdfium-binaries/releases/tag/chromium%2F8193
The upstream archive pdfium-wasm.tgz has SHA-256
52c8ff3dcc065439e3eb39244f25cec554768a4537a882adc42381c23475ade5.
The distributor's license and third-party notices are in this directory.

pdfium.js is the unchanged upstream loader. The upstream pdfium.wasm has
SHA-256 1bf2f58f73f8e721ff038b866d334c6b9d0ad7c1d1f3ffc5879b3776294461ee.
The checked-in wasm changes only its single memory section's maximum from
32768 pages (2 GiB) to 2048 pages (128 MiB), preserving the three-byte
unsigned LEB encoding. Its SHA-256 is d9c710b976d4d1312276ff3e7af8e1ac0636975be4187fa75eaa3be55197fa7b.
The loader and patched wasm hashes and memory declaration are checked by
verify_pdf_sandbox.py. Each PDF operation runs in a separate WebKit worker;
its input, output, elapsed time, memory and concurrency are bounded.

When updating PDFium, obtain and verify the new archive, review its licenses,
reapply and verify the memory maximum, update the pinned hashes, and rerun
the malformed, compressed-stream, cancellation and device tests. Keep the
worker's PDF parsing and rendering isolated from the app process.
