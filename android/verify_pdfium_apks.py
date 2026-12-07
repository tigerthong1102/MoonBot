#!/usr/bin/env python3
"""Check that APK packaging selected the pinned PDFium, not the wrapper's copy."""
import hashlib
import pathlib
import sys
import zipfile

EXPECTED = {
    "arm64-v8a": "b3f33d0b952bd6b666885a8f8e600bd8fdb58e9a4cf67d2e335ecb8fd20cf6ff",
    "armeabi-v7a": "757235b6f2ce0bdce77ed6295d1f525134488197947ec60aa8575a02677b06c2",
    "x86": "22a1ad9217803b7450f0aa404fabd0d05f25c14769267afbfba7e4b95d175b00",
    "x86_64": "3d5d6ca3dd658ec50b23dc0bd5c775cf1e2e80a8afe07d9ee8137150bfbe71e4",
}

if len(sys.argv) != 2:
    raise SystemExit("usage: verify_pdfium_apks.py APK_DIRECTORY")

apks = sorted(pathlib.Path(sys.argv[1]).glob("*.apk"))
if not apks:
    raise SystemExit("no APKs found")
seen = set()
for apk in apks:
    with zipfile.ZipFile(apk) as archive:
        names = set(archive.namelist())
        present = {abi for abi in EXPECTED if f"lib/{abi}/libpdfium.so" in names}
        if not present:
            raise SystemExit(f"{apk}: no PDFium engine")
        if "universal" in apk.name and present != set(EXPECTED):
            raise SystemExit(f"{apk}: incomplete universal APK")
        for abi in present:
            data = archive.read(f"lib/{abi}/libpdfium.so")
            if hashlib.sha256(data).hexdigest() != EXPECTED[abi]:
                raise SystemExit(f"{apk}: unexpected PDFium engine for {abi}")
        notice_root = pathlib.Path(__file__).parent / "app/src/main/assets/third_party/pdfium-8193"
        notices = {"assets/third_party/pdfium-8193/" + p.relative_to(notice_root).as_posix()
                   for p in notice_root.rglob("*") if p.is_file()}
        required = {"assets/third_party/pdfium-8193/" + p for p in
                    ("LICENSE", "WRAPPER-APACHE-2.0.txt", "licenses/pdfium.txt")}
        if not required.issubset(notices) or not notices.issubset(names):
            raise SystemExit(f"{apk}: missing PDFium notices")
        seen.update(present)
if seen != set(EXPECTED):
    raise SystemExit(f"missing ABIs: {sorted(set(EXPECTED) - seen)}")
print(f"Verified pinned PDFium and license in {len(apks)} APKs")
