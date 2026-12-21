from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import socketserver
import stat
import subprocess
import sys
import threading
import time
from PIL import Image, ImageOps

from usb_camera import UsbCamera

try:
    from picamera2 import Picamera2
except ImportError:
    Picamera2 = None

try:
    from libcamera import Rectangle, controls
except ImportError:
    Rectangle = None
    controls = None


def _default_web_frame_path() -> str:
    project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    return os.path.join(project_root, "data", "camera_feed", "web_live.jpg")


DAEMON_HOST = os.getenv("WHISPLAY_CAMERA_DAEMON_HOST", "127.0.0.1")
DAEMON_PORT = int(os.getenv("WHISPLAY_CAMERA_DAEMON_PORT", "18765"))
DAEMON_TIMEOUT_SEC = float(os.getenv("WHISPLAY_CAMERA_DAEMON_TIMEOUT_SEC", "2"))
USB_ROTATIONS = {
    "0": None,
    "90": Image.Transpose.ROTATE_270,
    "180": Image.Transpose.ROTATE_180,
    "270": Image.Transpose.ROTATE_90,
}


def _usb_camera_rotation() -> str:
    rotation = os.getenv("USB_CAMERA_ROTATION", "").strip() or "0"
    if rotation in USB_ROTATIONS:
        return rotation
    print("[Camera] USB_CAMERA_ROTATION must be 0, 90, 180, or 270; using 0",
          file=sys.stderr)
    return "0"


class SharedCameraService:
    def __init__(self):
        self.web_frame_path = _default_web_frame_path()
        os.makedirs(os.path.dirname(self.web_frame_path), exist_ok=True)

        self.usb_device = os.getenv("USB_CAMERA_DEVICE", "").strip()
        self.high_quality = not self.usb_device and os.getenv("WHISPLAY_CAMERA_HIGH_QUALITY", "").lower() in ("true", "1")
        self.capture_width = max(64, int(os.getenv("WHISPLAY_CAMERA_WIDTH", "640" if self.high_quality else "560")))
        self.capture_height = max(64, int(os.getenv("WHISPLAY_CAMERA_HEIGHT", "360" if self.high_quality else "480")))
        default_interval = "100" if self.usb_device else ("67" if self.high_quality else "200")
        interval_ms = int(os.getenv("WHISPLAY_CAMERA_DAEMON_INTERVAL_MS", default_interval))
        self.stream_interval_sec = max(0.05, interval_ms / 1000)

        self.usb_resolution = os.getenv("USB_CAMERA_SIZE", "640x480")
        self.usb_rotation = _usb_camera_rotation() if self.usb_device else "0"
        self.usb_camera = None
        if self.usb_device:
            self._remove_web_frame()
        self.still_size = (
            max(64, int(os.getenv("WHISPLAY_CAMERA_STILL_WIDTH", "2304"))),
            max(64, int(os.getenv("WHISPLAY_CAMERA_STILL_HEIGHT", "1296"))),
        )
        self.picam2 = None
        self.running = True
        self.stream_ref_count = 0
        self.state_lock = threading.Lock()
        self.camera_lock = threading.Lock()

        self.worker = threading.Thread(target=self._stream_loop, daemon=True)
        self.worker.start()

    def _ensure_camera_ready(self) -> None:
        if Picamera2 is None:
            raise RuntimeError("Picamera2 is unavailable")
        if self.picam2 is not None:
            return
        camera = Picamera2()
        try:
            preview_controls = {}
            if self.high_quality and controls is not None and "AfMode" in camera.camera_controls:
                preview_controls["AfMode"] = controls.AfModeEnum.Continuous
            sensor = {}
            if self.high_quality and camera.camera_properties.get("Model", "").startswith("imx708"):
                sensor = {"output_size": (2304, 1296), "bit_depth": 10}
            main = {"size": (self.capture_width, self.capture_height)}
            if self.high_quality:
                main["format"] = "BGR888"
                config = camera.create_preview_configuration(
                    main=main, buffer_count=3, sensor=sensor, controls=preview_controls,
                )
            else:
                config = camera.create_preview_configuration(main=main)
            camera.configure(config)
            camera.start()
        except Exception:
            camera.close()
            raise
        self.picam2 = camera

    def _has_stream(self):
        with self.state_lock:
            return self.stream_ref_count > 0

    def _close_camera(self):
        if self.picam2 is not None:
            camera, self.picam2 = self.picam2, None
            camera.close()

    def _capture_frame_image(self, require_stream=False):
        with self.camera_lock:
            if require_stream and not self._has_stream():
                return None
            if self.usb_device:
                if not self._usb_device_connected():
                    raise RuntimeError(f"USB camera disconnected: {self.usb_device}")
                if self.usb_camera is None:
                    self.usb_camera = UsbCamera(self.usb_device, self.usb_resolution)
                try:
                    image = self.usb_camera.capture()
                    if not self._usb_device_connected():
                        raise RuntimeError(f"USB camera disconnected: {self.usb_device}")
                    transform = USB_ROTATIONS[self.usb_rotation]
                    return image if transform is None else image.transpose(transform)
                except RuntimeError:
                    self._close_usb_camera()
                    self._remove_web_frame()
                    raise
            self._ensure_camera_ready()
            frame = self.picam2.capture_array()
        image = Image.fromarray(frame)
        if image.mode != "RGB":
            image = image.convert("RGB")
        return image

    def _capture_still(self, target_path):
        temp_path = f"{target_path}.tmp.jpg"
        with self.camera_lock:
            try:
                self._ensure_camera_ready()
                camera = self.picam2
                still_controls = {}
                if controls is not None and "AeExposureMode" in camera.camera_controls:
                    still_controls["AeExposureMode"] = controls.AeExposureModeEnum.Short
                if controls is not None and "AfMode" in camera.camera_controls:
                    deadline = time.monotonic() + 1.2
                    metadata = camera.capture_metadata()
                    while (metadata.get("AfState") != controls.AfStateEnum.Focused
                           and time.monotonic() < deadline):
                        metadata = camera.capture_metadata()
                    if "LensPosition" in metadata:
                        still_controls["AfMode"] = controls.AfModeEnum.Manual
                        still_controls["LensPosition"] = metadata["LensPosition"]
                config = camera.create_still_configuration(
                    main={"size": self.still_size},
                    buffer_count=1,
                    queue=False,
                    controls=still_controls,
                )
                camera.options["quality"] = 95
                metadata = camera.switch_mode_and_capture_file(
                    config, temp_path, format="jpeg", delay=3
                )
                os.replace(temp_path, target_path)
                return {
                    key: float(metadata[key]) for key in
                    ("ExposureTime", "AnalogueGain", "LensPosition")
                    if key in metadata
                }
            finally:
                if os.path.exists(temp_path):
                    os.remove(temp_path)
                if not self._has_stream():
                    self._close_camera()

    def _write_web_frame(self, image: Image.Image) -> None:
        temp_path = f"{self.web_frame_path}.tmp"
        image.save(temp_path, format="JPEG", quality=80)
        os.replace(temp_path, self.web_frame_path)

    def _remove_web_frame(self) -> None:
        try:
            os.unlink(self.web_frame_path)
        except FileNotFoundError:
            pass

    def _close_usb_camera(self) -> None:
        if self.usb_camera is not None:
            self.usb_camera.close()
            self.usb_camera = None

    def _usb_device_connected(self) -> bool:
        try:
            return stat.S_ISCHR(os.stat(self.usb_device).st_mode)
        except OSError:
            return False

    def _focus_at(self, normalized_x: float, normalized_y: float) -> dict:
        if self.usb_device:
            return {"ok": True, "supported": False}
        with self.camera_lock:
            self._ensure_camera_ready()
            available = self.picam2.camera_controls
            if controls is None or Rectangle is None or "AfMode" not in available:
                return {"ok": True, "supported": False}

            x = min(1.0, max(0.0, float(normalized_x)))
            y = min(1.0, max(0.0, float(normalized_y)))
            metadata = self.picam2.capture_metadata()
            crop = metadata.get("ScalerCrop")

            if crop is not None and all(
                hasattr(crop, attr) for attr in ("x", "y", "width", "height")
            ):
                crop_x, crop_y = crop.x, crop.y
                crop_width, crop_height = crop.width, crop.height
            else:
                pixel_size = self.picam2.camera_properties.get("PixelArraySize")
                if pixel_size is None:
                    return {"ok": True, "supported": False}
                crop_x = 0
                crop_y = 0
                if hasattr(pixel_size, "width") and hasattr(pixel_size, "height"):
                    crop_width = pixel_size.width
                    crop_height = pixel_size.height
                else:
                    crop_width, crop_height = pixel_size[0], pixel_size[1]

            window_width = max(32, int(crop_width * 0.2))
            window_height = max(32, int(crop_height * 0.2))
            center_x = crop_x + int(crop_width * x)
            center_y = crop_y + int(crop_height * y)
            window_x = min(
                crop_x + crop_width - window_width,
                max(crop_x, center_x - window_width // 2),
            )
            window_y = min(
                crop_y + crop_height - window_height,
                max(crop_y, center_y - window_height // 2),
            )

            focus_controls = {"AfMode": controls.AfModeEnum.Auto}
            if "AfWindows" in available and "AfMetering" in available:
                focus_controls.update(
                    {
                        "AfMetering": controls.AfMeteringEnum.Windows,
                        "AfWindows": [
                            Rectangle(
                                window_x,
                                window_y,
                                window_width,
                                window_height,
                            )
                        ],
                    }
                )
            if "AfTrigger" in available:
                focus_controls["AfTrigger"] = controls.AfTriggerEnum.Start
            self.picam2.set_controls(focus_controls)
            return {"ok": True, "supported": True}

    def _stream_loop(self) -> None:
        while self.running:
            if not self._has_stream() or (self.usb_device and not self._usb_device_connected()):
                with self.camera_lock:
                    if not self._has_stream() or (self.usb_device and not self._usb_device_connected()):
                        if self.usb_camera is not None:
                            self._close_usb_camera()
                            self._remove_web_frame()
                        if not self.usb_device:
                            self._close_camera()
                time.sleep(0.05)
                continue
            next_frame = time.monotonic() + self.stream_interval_sec
            try:
                image = self._capture_frame_image(require_stream=True)
                if image is not None:
                    self._write_web_frame(image)
            except Exception:
                if self.usb_device:
                    self._remove_web_frame()
                time.sleep(0.2)
                continue
            time.sleep(max(0, next_frame - time.monotonic()))

    def stop(self) -> None:
        self.running = False
        self.worker.join(timeout=1)
        with self.camera_lock:
            self._close_usb_camera()
            if self.usb_device:
                self._remove_web_frame()
            self._close_camera()

    def handle_command(self, payload: dict) -> dict:
        cmd = str(payload.get("cmd", "")).strip().lower()

        if cmd in ["status", "ping"]:
            with self.state_lock:
                active = self.stream_ref_count
            ready = Picamera2 is not None
            if self.usb_device:
                ready = self._usb_device_connected() and shutil.which("ffmpeg") is not None
            return {
                "ok": True, "stream_ref_count": active, "ready": ready,
                "usb_rotation": self.usb_rotation,
                "camera_open": self.picam2 is not None or self.usb_camera is not None,
            }

        if cmd == "set_usb_rotation":
            rotation = payload.get("rotation")
            if not self.usb_device:
                return {"ok": False, "error": "USB camera is not configured"}
            if not isinstance(rotation, str) or rotation not in USB_ROTATIONS:
                return {"ok": False, "error": "rotation must be 0, 90, 180, or 270"}
            # Capture reads this setting after acquiring a frame. A rotation
            # request can be acknowledged while FFmpeg is warming up.
            self.usb_rotation = rotation
            return {"ok": True}

        if cmd == "start_stream":
            with self.state_lock:
                self.stream_ref_count += 1
                active = self.stream_ref_count
            return {"ok": True, "stream_ref_count": active}

        if cmd == "stop_stream":
            with self.state_lock:
                self.stream_ref_count = max(0, self.stream_ref_count - 1)
                active = self.stream_ref_count
            return {"ok": True, "stream_ref_count": active}

        if cmd == "capture":
            target = str(payload.get("path", "")).strip()
            if not target:
                return {"ok": False, "error": "missing capture path"}
            target_path = os.path.abspath(target)
            os.makedirs(os.path.dirname(target_path), exist_ok=True)
            try:
                if not self.high_quality:
                    image = self._capture_frame_image()
                    image.save(target_path, format="JPEG", quality=95)
                    return {"ok": True, "path": target_path}
                metadata = self._capture_still(target_path)
                return {"ok": True, "path": target_path, "metadata": metadata}
            except Exception as e:
                return {"ok": False, "error": str(e)}

        if cmd == "focus":
            try:
                return self._focus_at(payload.get("x", 0.5), payload.get("y", 0.5))
            except Exception as e:
                return {"ok": False, "error": str(e)}

        return {"ok": False, "error": f"unknown command: {cmd}"}


SERVICE_INSTANCE = None


class CameraDaemonHandler(socketserver.StreamRequestHandler):
    def handle(self):
        global SERVICE_INSTANCE
        while True:
            raw = self.rfile.readline()
            if not raw:
                return
            try:
                payload = json.loads(raw.decode("utf-8").strip() or "{}")
            except Exception:
                self.wfile.write(b'{"ok": false, "error": "invalid json"}\n')
                self.wfile.flush()
                continue
            if payload.get("cmd") == "capture" and SERVICE_INSTANCE.high_quality:
                watchdog = threading.Timer(5.0, os._exit, args=(1,))
                watchdog.daemon = True
                watchdog.start()
                try:
                    response = SERVICE_INSTANCE.handle_command(payload)
                finally:
                    watchdog.cancel()
            else:
                response = SERVICE_INSTANCE.handle_command(payload)
            self.wfile.write((json.dumps(response) + "\n").encode("utf-8"))
            self.wfile.flush()


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def run_daemon(host: str, port: int) -> None:
    global SERVICE_INSTANCE
    SERVICE_INSTANCE = SharedCameraService()
    server = ThreadedTCPServer((host, port), CameraDaemonHandler)
    print(f"[CameraDaemon] Listening on {host}:{port}")
    try:
        server.serve_forever()
    finally:
        server.server_close()
        SERVICE_INSTANCE.stop()


def camera_daemon_request(
    cmd: str,
    payload: dict | None = None,
    timeout: float | None = None,
) -> dict:
    if timeout is None:
        timeout = max(12.0, DAEMON_TIMEOUT_SEC) if cmd == "capture" else DAEMON_TIMEOUT_SEC
    data = {"cmd": cmd}
    if payload:
        data.update(payload)
    with socket.create_connection((DAEMON_HOST, DAEMON_PORT), timeout=timeout) as sock:
        sock.sendall((json.dumps(data) + "\n").encode("utf-8"))
        sock_file = sock.makefile("r")
        line = sock_file.readline().strip()
        if not line:
            return {"ok": False, "error": "empty response"}
        return json.loads(line)


def ensure_camera_daemon(timeout_sec: float = 8.0) -> bool:
    try:
        response = camera_daemon_request("status", timeout=0.4)
    except Exception:
        response = {}
    if response.get("ok"):
        if os.getenv("USB_CAMERA_DEVICE", "").strip():
            rotation = _usb_camera_rotation()
            if response.get("usb_rotation", "0") != rotation:
                result = camera_daemon_request("set_usb_rotation", {"rotation": rotation})
                if not result.get("ok"):
                    print(f"[Camera] Could not apply USB rotation: {result.get('error')}",
                          file=sys.stderr)
        return True

    subprocess.Popen(
        [sys.executable, os.path.abspath(__file__), "--daemon"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )

    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            response = camera_daemon_request("status", timeout=0.5)
            if response.get("ok"):
                return True
        except Exception:
            time.sleep(0.1)
    return False


class CameraThread(threading.Thread):
    def __init__(self, whisplay, image_path):
        super().__init__()
        self.whisplay = whisplay
        self.running = False
        self.capture_image = None
        self.image_path = image_path
        self.web_frame_path = _default_web_frame_path()
        self.high_quality = not os.getenv("USB_CAMERA_DEVICE", "").strip() and os.getenv("WHISPLAY_CAMERA_HIGH_QUALITY", "").lower() in ("true", "1")
        self.frame_poll_sec = max(
            0.03,
            int(os.getenv("WHISPLAY_CAMERA_UI_POLL_MS", "40" if self.high_quality else "80")) / 1000,
        )
        self._stream_started = False
        self._stream_ready = threading.Event()

    def start(self):
        self.running = True
        return super().start()

    def _draw_image_to_display(self, image: Image.Image) -> None:
        from utils import ImageUtils

        if image.mode != "RGB":
            image = image.convert("RGB")
        if not self.high_quality:
            image = image.resize((self.whisplay.LCD_WIDTH, self.whisplay.LCD_HEIGHT), Image.LANCZOS)
        else:
            image = ImageOps.pad(image, (self.whisplay.LCD_WIDTH, self.whisplay.LCD_HEIGHT),
                                 Image.BILINEAR, color="black")
        pixel_bytes = ImageUtils.image_to_rgb565(
            image,
            self.whisplay.LCD_WIDTH,
            self.whisplay.LCD_HEIGHT,
        )
        self.whisplay.draw_image(
            0,
            0,
            self.whisplay.LCD_WIDTH,
            self.whisplay.LCD_HEIGHT,
            pixel_bytes,
        )

    def run(self):
        try:
            if not ensure_camera_daemon():
                print("[Camera] Failed to connect/start camera daemon")
                return
            if not self.running:
                return
            response = camera_daemon_request("start_stream")
            self._stream_started = bool(response.get("ok"))
            self._stream_ready.set()
            if not self._stream_started:
                return
            last_frame = time.time_ns()
            while self.running and self.capture_image is None:
                try:
                    with open(self.web_frame_path, "rb") as frame:
                        frame_time = os.fstat(frame.fileno()).st_mtime_ns
                        if frame_time > last_frame:
                            with Image.open(frame) as image:
                                self._draw_image_to_display(image)
                            last_frame = frame_time
                except (OSError, ValueError):
                    pass
                time.sleep(self.frame_poll_sec)

            if self.capture_image is not None and self.running:
                self._draw_image_to_display(self.capture_image)
                time.sleep(2)
        finally:
            self._stream_ready.set()
            if self._stream_started:
                try:
                    camera_daemon_request("stop_stream")
                except Exception as exc:
                    print(f"[Camera] Stop stream failed: {exc}")
                finally:
                    self._stream_started = False

    def capture(self):
        if not self._stream_ready.wait(timeout=8.0) or not self.running or not self._stream_started:
            print("[Camera] Preview did not start before shutter timeout")
            return False
        try:
            response = camera_daemon_request("capture", {"path": self.image_path},
                                             timeout=max(6 if self.high_quality else 12, DAEMON_TIMEOUT_SEC))
            if not response.get("ok"):
                print(f"[Camera] Capture failed: {response.get('error', 'unknown error')}")
                return False
            with Image.open(self.image_path) as image:
                image.draft("RGB", (self.whisplay.LCD_WIDTH, self.whisplay.LCD_HEIGHT))
                self.capture_image = image.convert("RGB")
            print(f"[Camera] Captured image saved to {self.image_path}")
            return True
        except Exception as exc:
            print(f"[Camera] Capture failed: {exc}")
            # Keep the next camera session from having to cold-start the daemon.
            threading.Thread(target=ensure_camera_daemon, daemon=True).start()
            return False

    def stop(self):
        self.running = False
        if self.is_alive():
            self.join(timeout=1.0)


def _main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--daemon", action="store_true", help="Run camera daemon")
    parser.add_argument(
        "--ensure-daemon",
        action="store_true",
        help="Ensure daemon is running and exit",
    )
    args = parser.parse_args()

    if args.ensure_daemon:
        ok = ensure_camera_daemon()
        print("[CameraDaemon] ready" if ok else "[CameraDaemon] failed")
        return 0 if ok else 1

    if args.daemon:
        run_daemon(DAEMON_HOST, DAEMON_PORT)
        return 0

    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(_main())
