import sys
from pathlib import Path
from zipfile import ZipFile


def verify_unsigned_bundle(path):
    with ZipFile(path) as archive:
        # APK Signature Scheme v2+ stores its magic immediately before the ZIP central directory.
        if archive.start_dir >= 16:
            with path.open("rb") as stream:
                stream.seek(archive.start_dir - 16)
                if stream.read(16) == b"APK Sig Block 42":
                    raise ValueError("Unexpected APK signing block in Android App Bundle")
        names = archive.namelist()
        required = {"BundleConfig.pb", "base/manifest/AndroidManifest.xml"}
        if not required.issubset(names) or len(names) != len(set(names)):
            raise ValueError("Expected an Android App Bundle with unique entries")
        for name in names:
            parts = name.upper().split("/")
            if len(parts) == 2 and parts[0] == "META-INF":
                if parts[1].endswith((".SF", ".RSA", ".DSA", ".EC")) or parts[1].startswith("SIG-"):
                    raise ValueError("Internal release bundle contains JAR signature material")
        if archive.testzip() is not None:
            raise ValueError("Corrupt Android App Bundle")


if __name__ == "__main__":
    verify_unsigned_bundle(Path(sys.argv[1]))
