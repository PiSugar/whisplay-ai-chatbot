import runpy
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

HELPER = Path(__file__).resolve().parents[1] / "docs/luckfox-kiosk/whisplay-chromium-checkpoint"
helper = runpy.run_path(str(HELPER))
set_offset = helper["set_clock_offset"]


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


class WindowTests(unittest.TestCase):
    def test_slow_query_can_recover_within_window_deadline(self):
        wait = helper["wait_window"]
        run = Mock(side_effect=[subprocess.TimeoutExpired("xdotool", 8), None])
        with patch.dict(wait.__globals__, run=run, log=Mock(), SOCKET=Mock(is_socket=lambda: True)), \
                patch("time.monotonic", side_effect=[0, 0, 8, 8.5, 9]), patch("time.sleep"):
            wait(None, 12)
        self.assertEqual([call.kwargs["timeout"] for call in run.call_args_list], [8, 3.5])

    def test_timeout_identifies_window_and_stops_retrying(self):
        wait = helper["wait_window"]
        run = Mock(side_effect=subprocess.TimeoutExpired("xdotool", 3))
        with patch.dict(wait.__globals__, run=run, SOCKET=Mock(is_socket=lambda: True)), \
                patch("time.monotonic", side_effect=[0, 0, 3, 3]), patch("time.sleep"), \
                self.assertRaisesRegex(TimeoutError, "LyraResponded not visible after 3s"):
            wait(None, 3, "LyraResponded")
        run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
