StartupBot uses io.legere:pdfiumandroid 2.0.3 (Apache-2.0) as its JNI
wrapper. Its bundled PDFium binary is replaced with PDFium chromium/8193,
published 2026-11-30 by https://github.com/bblanchon/pdfium-binaries.
The wrapper license and the binary distributor's license and included
third-party licenses are in this directory.

Source: https://github.com/bblanchon/pdfium-binaries/releases/tag/chromium%2F8193
Archive SHA-256 values:
  android-arm:   4212a157e52d0a436db4d70b6f67120a3f915013d73305bb50ee08032982b877
  android-arm64: 669a927863bb2b2d827ed928dee7badef7c3ee2d42693a3d6b19d7e170e78768
  android-x64:   a3e1089adbd6a2bf7ad2cd33335eb00699bd66ce39568515d1eba037b4c3cfcc
  android-x86:   ea4c5da00a7ad8c09e4ace4950a3f0acddec1db9a2df2d4497ce67fe6670c7df

The native binaries are pinned in jniLibs. Release maintenance must check
PDFium advisories and update all ABIs, notices, hashes and isolated-process
tests together. A wrapper release number alone does not establish the
version or security of the native PDFium engine.
