/** Apply hardware-only idle overrides without overwriting the requested LED color. */
export function idleDisplayPayload<T extends { brightness?: number; RGB?: string }>(
  payload: T,
  state: { status: string; camera_mode: boolean; RGB: string },
  appColor: string | null,
  env = process.env,
): T {
  const idle = state.status === "idle" && !state.camera_mode;
  const level = Number(env.WHISPLAY_IDLE_BRIGHTNESS);
  const result = { ...payload };
  if (idle && Number.isInteger(level) && level >= 1 && level <= 100) {
    result.brightness = level;
  }
  if (state.camera_mode || state.status === "camera") result.brightness = 100;
  if (env.WHISPLAY_IDLE_LED_OFF === "true" && ("RGB" in payload || "status" in payload || "camera_mode" in payload)) {
    result.RGB = idle ? "#000000" : state.RGB;
  }
  if (appColor !== null && "RGB" in result) result.RGB = appColor;
  return result;
}
