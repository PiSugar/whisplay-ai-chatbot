export type HatPlusUiMode = "web" | "lvgl";
export function hatPlusUiMode(): HatPlusUiMode {
  return process.env.WHISPLAY_HAT_PLUS_UI?.trim().toLowerCase() === "lvgl" ? "lvgl" : "web";
}

export function hostAudioOnly(): boolean {
  return process.env.WHISPLAY_LUCKFOX_CHROOT === "1";
}
