"""Hardware-independent checks for CSI still capture and existing USB behavior."""
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import camera


class FakePiCamera:
    camera_controls = {"AfMode": True, "AeExposureMode": True}
    camera_properties = {"Model": "imx708_wide"}

    def __init__(self):
        self.options = {}
        self.closed = False

    def create_preview_configuration(self, **config):
        if "sensor" in config:
            assert config["main"]["size"] == (640, 360)
            assert config["sensor"]["output_size"] == (2304, 1296)
        return config

    def configure(self, config):
        self.size = config["main"]["size"]

    def start(self):
        pass

    def close(self):
        self.closed = True

    def capture_array(self):
        return Image.new("RGB", self.size)

    def capture_metadata(self):
        return {"AfState": "focused", "LensPosition": 2.0}

    def create_still_configuration(self, **config):
        assert config["controls"]["LensPosition"] == 2.0
        assert config["buffer_count"] == 1
        return config

    def switch_mode_and_capture_file(self, config, filename, **kwargs):
        Image.new("RGB", config["main"]["size"]).save(filename)
        return {"ExposureTime": 5000}


class FakeUsbCamera:
    def __init__(self, device, resolution):
        self.closed = False

    def capture(self):
        return Image.new("RGB", (640, 480))

    def close(self):
        self.closed = True


class CameraQualityTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.preview = Path(self.directory.name) / "preview.jpg"
        self.addCleanup(patch.stopall)
        patch("camera._default_web_frame_path", return_value=str(self.preview)).start()
        patch.dict(os.environ, {"USB_CAMERA_DEVICE": "", "WHISPLAY_CAMERA_HIGH_QUALITY": "true", "WHISPLAY_CAMERA_WIDTH": "640",
            "WHISPLAY_CAMERA_HEIGHT": "360", "WHISPLAY_CAMERA_STILL_WIDTH": "2304",
            "WHISPLAY_CAMERA_STILL_HEIGHT": "1296"}).start()
        patch("camera.Picamera2", FakePiCamera).start()
        patch("camera.Image.fromarray", side_effect=lambda frame: frame.copy()).start()
        patch("camera.controls", SimpleNamespace(
            AfModeEnum=SimpleNamespace(Continuous="continuous", Manual="manual"),
            AfStateEnum=SimpleNamespace(Focused="focused"),
            AeExposureModeEnum=SimpleNamespace(Short="short"),
        )).start()

    def make_service(self):
        service = camera.SharedCameraService()
        self.addCleanup(service.stop)
        return service

    def wait_until(self, predicate):
        deadline = time.monotonic() + 2
        while not predicate() and time.monotonic() < deadline:
            time.sleep(0.03)
        self.assertTrue(predicate())

    def test_csi_preview_still_and_idle_release(self):
        service = self.make_service()
        service.handle_command({"cmd": "start_stream"})
        self.wait_until(self.preview.exists)
        with Image.open(self.preview) as preview:
            self.assertEqual(preview.size, (640, 360))
        destination = Path(self.directory.name) / "still.jpg"
        result = service.handle_command({"cmd": "capture", "path": str(destination)})
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["metadata"]["ExposureTime"], 5000)
        with Image.open(destination) as still:
            self.assertEqual(still.size, (2304, 1296))
        service.handle_command({"cmd": "stop_stream"})
        self.wait_until(lambda: not service.handle_command({"cmd": "status"})["camera_open"])

    def test_csi_direct_capture_without_preview_releases_camera(self):
        service = self.make_service()
        destination = Path(self.directory.name) / "still.jpg"
        response = service.handle_command({"cmd": "capture", "path": str(destination)})
        self.assertTrue(response["ok"], response)
        self.assertFalse(service.handle_command({"cmd": "status"})["camera_open"])

    def test_legacy_csi_retains_preview_sized_capture(self):
        os.environ["WHISPLAY_CAMERA_HIGH_QUALITY"] = "false"
        os.environ["WHISPLAY_CAMERA_WIDTH"] = "560"
        os.environ["WHISPLAY_CAMERA_HEIGHT"] = "480"
        service = self.make_service()
        destination = Path(self.directory.name) / "legacy.jpg"
        result = service.handle_command({"cmd": "capture", "path": str(destination)})
        self.assertTrue(result["ok"], result)
        with Image.open(destination) as frame:
            self.assertEqual(frame.size, (560, 480))
        self.wait_until(lambda: not service.handle_command({"cmd": "status"})["camera_open"])

    def test_usb_capture_keeps_resolution_and_rotation(self):
        os.environ["USB_CAMERA_DEVICE"] = "/dev/video0"
        os.environ["USB_CAMERA_ROTATION"] = "90"
        patch("camera.UsbCamera", FakeUsbCamera).start()
        patch.object(camera.SharedCameraService, "_usb_device_connected", return_value=True).start()
        service = self.make_service()
        service.handle_command({"cmd": "start_stream"})
        self.wait_until(self.preview.exists)
        with Image.open(self.preview) as frame:
            self.assertEqual(frame.size, (480, 640))
        destination = Path(self.directory.name) / "usb.jpg"
        result = service.handle_command({"cmd": "capture", "path": str(destination)})
        self.assertTrue(result["ok"], result)
        with Image.open(destination) as still:
            self.assertEqual(still.size, (480, 640))
        self.assertIsNone(service.picam2)
        service.handle_command({"cmd": "stop_stream"})
        self.wait_until(lambda: service.usb_camera is None)


if __name__ == "__main__":
    unittest.main()
