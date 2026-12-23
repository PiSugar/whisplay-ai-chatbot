import { display, getCurrentStatus, resetButtonState } from "../../device/display";

const CAMERA_LONG_PRESS_MS = 2000;
const CAMERA_EXIT_AFTER_CAPTURE_MS = 2000;
const highQualityCamera = ["true", "1"].includes((process.env.WHISPLAY_CAMERA_HIGH_QUALITY || "").toLowerCase());
const CAMERA_CAPTURE_TIMEOUT_MS = highQualityCamera && !process.env.USB_CAMERA_DEVICE?.trim() &&
  process.env.WEB_CAMERA_ENABLED !== "true" ? 6000 : 15000;
const CAMERA_CANCEL_CLICK_WINDOW_MS = 1200;
const CAMERA_CANCEL_CLICK_MAX_MS = 500;

let cameraModePressAt = 0;
let lastCancelClickAt: number | null = null;
let cameraModeLongPressTimer: NodeJS.Timeout | null = null;
let cameraModeExitAfterCaptureTimer: NodeJS.Timeout | null = null;
let onCameraModeExitCallback: () => void = () => {};

export function exitCameraMode(): void {
  if (!getCurrentStatus().camera_mode) {
    return;
  }
  resetCameraModeControl();
  resetButtonState();
  display({ camera_mode: false, camera_shot: "live" });
  onCameraModeExitCallback();
}

function clearCameraModeTimers(): void {
  if (cameraModeLongPressTimer) {
    clearTimeout(cameraModeLongPressTimer);
    cameraModeLongPressTimer = null;
  }
  if (cameraModeExitAfterCaptureTimer) {
    clearTimeout(cameraModeExitAfterCaptureTimer);
    cameraModeExitAfterCaptureTimer = null;
  }
}

export function resetCameraModeControl(): void {
  clearCameraModeTimers();
  cameraModePressAt = 0;
  lastCancelClickAt = null;
}

export function onCameraModeExit(callback: (() => void) | null): void {
  onCameraModeExitCallback = callback || (() => {});
}

export function enterCameraMode(captureImgPath: string): void {
  resetCameraModeControl();
  display({
    camera_mode: true,
    camera_shot: "live",
    capture_image_path: captureImgPath,
  });
}

export function handleCameraModePress(): void {
  cameraModePressAt = Date.now();
  if (cameraModeLongPressTimer) {
    clearTimeout(cameraModeLongPressTimer);
  }
  cameraModeLongPressTimer = setTimeout(() => {
    exitCameraMode();
  }, CAMERA_LONG_PRESS_MS);
}

export function handleCameraModeRelease(): void {
  const status = getCurrentStatus();
  if (!status.camera_mode) {
    resetCameraModeControl();
    return;
  }

  const duration = Date.now() - cameraModePressAt;
  if (cameraModeLongPressTimer) {
    clearTimeout(cameraModeLongPressTimer);
    cameraModeLongPressTimer = null;
  }

  if (cameraModePressAt > 0 && duration <= CAMERA_CANCEL_CLICK_MAX_MS && status.camera_shot !== "live") {
    const now = Date.now();
    if (lastCancelClickAt !== null && now - lastCancelClickAt <= CAMERA_CANCEL_CLICK_WINDOW_MS) {
      console.warn("[Camera] Repeated shutter presses, returning to idle");
      exitCameraMode();
      return;
    }
    lastCancelClickAt = now;
  }

  if (cameraModePressAt > 0 && duration <= CAMERA_LONG_PRESS_MS) {
    captureCameraImage();
  }

  cameraModePressAt = 0;
}

export function captureCameraImage(): void {
  const status = getCurrentStatus();
  if (!status.camera_mode || status.camera_shot !== "live") return;
  clearCameraModeTimers();
  display({ camera_capture: true, camera_shot: "pending" });
  // A disconnected hardware client may never acknowledge a shutter request.
  cameraModeExitAfterCaptureTimer = setTimeout(() => {
    if (getCurrentStatus().camera_shot === "pending") {
      console.warn("[Camera] Capture timed out, returning to idle");
      exitCameraMode();
    }
  }, CAMERA_CAPTURE_TIMEOUT_MS);
}

export function showCapturedPhoto(): void {
  clearCameraModeTimers();
  display({ camera_shot: "saved", image_icon_visible: true });
  cameraModeExitAfterCaptureTimer = setTimeout(exitCameraMode, CAMERA_EXIT_AFTER_CAPTURE_MS);
}

export function failCameraCapture(): void {
  if (getCurrentStatus().camera_shot === "pending") {
    exitCameraMode();
  }
}
