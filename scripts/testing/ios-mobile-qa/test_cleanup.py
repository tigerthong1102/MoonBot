"""Send signals only to the wrapper and verify it reaps its fixture before exiting."""
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time
import unittest


class CleanupTest(unittest.TestCase):
    def test_stop_wrapper(self):
        for sig in (signal.SIGTERM, signal.SIGINT):
            with self.subTest(sig=sig), tempfile.TemporaryDirectory() as tmp:
                with socket.socket() as reserved:
                    reserved.bind(("127.0.0.1", 0))
                    port = reserved.getsockname()[1]
                with subprocess.Popen(
                    [Path(__file__).with_name("prepare.sh").resolve(), str(port)],
                    env={**os.environ, "TMPDIR": tmp},
                ) as proc:
                    try:
                        deadline = time.monotonic() + 20
                        while True:
                            try:
                                with socket.create_connection(("127.0.0.1", port), 0.1):
                                    break
                            except OSError:
                                if proc.poll() is not None or time.monotonic() >= deadline:
                                    self.fail("fixture failed to start")
                                time.sleep(0.05)
                        self.assertEqual(len(list(Path(tmp).glob("startupbot-ios-qa.*/startupbot-mobile-*/pilot.sqlite"))), 1)
                        proc.send_signal(sig)
                        proc.wait(timeout=10)
                        with self.assertRaises(ConnectionRefusedError):
                            socket.create_connection(("127.0.0.1", port), 0.5)
                        self.assertEqual(list(Path(tmp).iterdir()), [])
                    finally:
                        if proc.poll() is None:
                            proc.terminate()


if __name__ == "__main__":
    unittest.main()
