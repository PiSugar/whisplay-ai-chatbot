import { saveEnvSetting } from "./save-env-setting";

const key = "AUTO_LISTENING_ENABLED";

export const isAutoListeningEnabled = (): boolean =>
  process.env[key]?.toLowerCase() === "true";

export function getVoiceDetectEndSilenceSeconds(value: string | undefined): number {
  const seconds = parseFloat(value ?? "");
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 1.5;
}

export function saveAutoListening(enabled: boolean, envPath?: string): void {
  saveEnvSetting(key, String(enabled), envPath);
}
