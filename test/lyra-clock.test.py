import runpy
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HELPER = Path(__file__).resolve().parents[1] / "docs/luckfox-kiosk/whisplay-chromium-checkpoint"
set_offset = runpy.run_path(str(HELPER))["set_clock_offset"]


class ClockTests(unittest.TestCase):
    def test_offset_is_fresh_and_never_negative(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(set_offset.__globals__, BASE=Path(root)):
            path = Path(root) / "offset"
            with patch("time.monotonic_ns", return_value=12_500_000_000):
                for saved, expected in [(0, 0), (42_500_000_001, 31), (12_500_000_000, 0),
                                        (39_500_000_000, 27), (1_000_000_000, 0)]:
                    set_offset(saved)
                    self.assertEqual(path.stat().st_size, 4096)
                    self.assertEqual(path.stat().st_mode & 0o777, 0o644)
                    self.assertEqual(struct.unpack_from("<I", path.read_bytes())[0], expected)

    def test_invalid_snapshot_time_is_rejected(self):
        with self.assertRaises(ValueError):
            set_offset(1 << 96)


if __name__ == "__main__":
    unittest.main()
