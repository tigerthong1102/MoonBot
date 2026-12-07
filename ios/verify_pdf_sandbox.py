#!/usr/bin/env python3
"""Verify the checked-in PDFium WebAssembly memory ceiling and provenance."""
import hashlib
import pathlib

root = pathlib.Path(__file__).parent / "Sources/CompanionCore/PdfSandbox"
wasm = (root / "pdfium.wasm").read_bytes()
js = (root / "pdfium.js").read_bytes()
expected_wasm = "d9c710b976d4d1312276ff3e7af8e1ac0636975be4187fa75eaa3be55197fa7b"
expected_js = "4fb0a212e4e5856f0cd7a9877365d0f5d04f6efb170a334d764af1524198146a"
if hashlib.sha256(wasm).hexdigest() != expected_wasm or hashlib.sha256(js).hexdigest() != expected_js:
    raise SystemExit("Unexpected PDFium sandbox binary or loader")
if wasm[:8] != b"\0asm\x01\0\0\0":
    raise SystemExit("Invalid WebAssembly header")

def read_number(pos):
    value = shift = 0
    while shift < 35 and pos < len(wasm):
        byte = wasm[pos]; pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
        shift += 7
    raise ValueError("invalid LEB128")

pos = 8
while pos < len(wasm):
    section = wasm[pos]; pos += 1
    size, pos = read_number(pos)
    end = pos + size
    if end > len(wasm):
        raise SystemExit("Truncated WebAssembly section")
    if section == 5:
        count, item = read_number(pos)
        flags, item = read_number(item)
        initial, item = read_number(item)
        maximum, item = read_number(item)
        if count != 1 or flags != 1 or initial > 2048 or maximum != 2048 or item != end:
            raise SystemExit("PDFium WebAssembly memory is not capped at 128 MiB")
        print("Verified PDFium WebAssembly: one memory, maximum 128 MiB")
        break
    pos = end
else:
    raise SystemExit("Missing WebAssembly memory declaration")
