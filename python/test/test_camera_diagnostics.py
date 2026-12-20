import contextlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import camera


class CameraDiagnosticTests(unittest.TestCase):
    def diagnose(self, env, cameras=None, status=None):
        output = io.StringIO()
        with patch.dict(os.environ, env, clear=True), \
                patch.object(camera, "Picamera2") as picamera, \
                patch.object(camera, "camera_daemon_request") as request, \
                contextlib.redirect_stdout(output):
            picamera.global_camera_info.return_value = cameras or []
            request.return_value = status if status is not None else {
                "ok": True, "ready": True, "backend": "picamera2", "usb_device": "",
            }
            result = camera.diagnose_camera()
        return result, output.getvalue()

    def test_disabled_reports_enable_setting(self):
        result, output = self.diagnose({}, [{"Model": "imx708"}])
        self.assertEqual(result, 1)
        self.assertIn("ENABLE_CAMERA=true", output)

    def test_missing_picamera2_has_install_hint(self):
        with patch.dict(os.environ, {"ENABLE_CAMERA": "true"}, clear=True), \
                patch.object(camera, "Picamera2", None), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(camera.diagnose_camera(), 1)
        self.assertIn("sudo apt install python3-picamera2", output.getvalue())

    def test_no_camera_reports_ribbon_and_enumeration_hint(self):
        result, output = self.diagnose({"ENABLE_CAMERA": "true"})
        self.assertEqual(result, 1)
        self.assertIn("rpicam-hello --list-cameras", output)

    def test_detected_camera_and_daemon(self):
        result, output = self.diagnose({"ENABLE_CAMERA": "true"}, [{"Model": "imx708"}])
        self.assertEqual(result, 0)
        self.assertIn("imx708", output)
        self.assertIn("Setup checks passed", output)

    def test_preview_error_is_reported(self):
        result, output = self.diagnose(
            {"ENABLE_CAMERA": "true"}, [{"Model": "imx708"}],
            {"ok": True, "ready": True, "backend": "picamera2", "usb_device": "", "last_error": "Camera busy"},
        )
        self.assertEqual(result, 1)
        self.assertIn("Camera busy", output)

    def test_browser_camera_skips_pi_dependencies(self):
        with patch.object(camera, "Picamera2", None), \
                patch.object(camera, "camera_daemon_request") as request, \
                patch.dict(os.environ, {"ENABLE_CAMERA": "true", "WEB_CAMERA_ENABLED": "true"}, clear=True), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(camera.diagnose_camera(), 0)
        request.assert_not_called()
        self.assertIn("browser", output.getvalue())

    def test_usb_camera_checks_device_and_ffmpeg_without_picamera2(self):
        with patch.object(camera, "Picamera2", None), \
                patch.dict(os.environ, {"ENABLE_CAMERA": "true", "USB_CAMERA_DEVICE": "/dev/video0"}, clear=True), \
                patch.object(camera, "_usb_device_connected", return_value=True), \
                patch.object(camera.shutil, "which", return_value=None), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(camera.diagnose_camera(), 1)
        self.assertIn("sudo apt install ffmpeg", output.getvalue())

    def test_running_daemon_reports_device_switch(self):
        env = {"ENABLE_CAMERA": "true", "USB_CAMERA_DEVICE": "/dev/video0"}
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, env, clear=True), \
                patch.object(camera, "_default_web_frame_path", return_value=str(Path(directory) / "live.jpg")), \
                patch.object(camera, "_usb_device_connected", return_value=True), \
                patch.object(camera.shutil, "which", return_value="/usr/bin/ffmpeg"):
            service = camera.SharedCameraService()
            try:
                status = service.handle_command({"cmd": "status"})
                self.assertEqual((status["backend"], status["usb_device"]), ("usb", "/dev/video0"))
                with patch.object(camera, "camera_daemon_request", side_effect=lambda cmd, **kw: service.handle_command({"cmd": cmd})):
                    with contextlib.redirect_stdout(io.StringIO()):
                        self.assertEqual(camera.diagnose_camera(), 0)
                    os.environ["USB_CAMERA_DEVICE"] = "/dev/video1"
                    with contextlib.redirect_stdout(io.StringIO()) as output:
                        self.assertEqual(camera.diagnose_camera(), 1)
                self.assertIn("/dev/video0", output.getvalue())
                self.assertIn("/dev/video1", output.getvalue())
                self.assertIn("restart", output.getvalue().lower())
                self.assertNotIn("Setup checks passed", output.getvalue())
            finally:
                service.stop()

    def test_legacy_daemon_configuration_is_unverified(self):
        for status in (
            {"ok": True, "ready": True},
            {"ok": True, "ready": True, "backend": "picamera2"},
        ):
            with self.subTest(status=status):
                result, output = self.diagnose({"ENABLE_CAMERA": "true"}, [{"Model": "imx708"}], status)
                self.assertEqual(result, 1)
                self.assertIn("cannot verify", output.lower())
                self.assertNotIn("Setup checks passed", output)

    def test_daemon_backend_mismatch(self):
        result, output = self.diagnose(
            {"ENABLE_CAMERA": "true"}, [{"Model": "imx708"}],
            {"ok": True, "ready": True, "backend": "usb", "usb_device": "/dev/video0"},
        )
        self.assertEqual(result, 1)
        self.assertIn("restart", output.lower())

    def test_missing_picamera2_rejects_stream_without_incrementing_count(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.dict(os.environ, {}, clear=True), \
                patch.object(camera, "Picamera2", None), \
                patch.object(camera, "_default_web_frame_path", return_value=str(Path(directory) / "live.jpg")):
            service = camera.SharedCameraService()
            try:
                result = service.handle_command({"cmd": "start_stream"})
                self.assertFalse(result["ok"])
                self.assertIn("python3-picamera2", result["error"])
                status = service.handle_command({"cmd": "status"})
                self.assertFalse(status["ready"])
                self.assertEqual(status["stream_ref_count"], 0)
            finally:
                service.stop()


if __name__ == "__main__":
    unittest.main()
