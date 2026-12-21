import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";

dotenv.config();

function validBrightness(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100;
}

function fromEnv(key: string, fallback: number): number {
  const value = Number(process.env[key]);
  return validBrightness(value) ? value : fallback;
}

const settingsFile = process.env.WHISPLAY_DISPLAY_SETTINGS_PATH ||
  path.join(os.homedir(), ".whisplay-display-settings.json");
const idle = fromEnv("WHISPLAY_IDLE_BRIGHTNESS", 100);
const camera = 100;
export const idleLedOff = ["true", "1"].includes((process.env.WHISPLAY_IDLE_LED_OFF || "").toLowerCase());

let conversation = fromEnv("WHISPLAY_ACTIVE_BRIGHTNESS", 100);
try {
  const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  if (validBrightness(saved.conversation)) conversation = saved.conversation;
} catch (error: any) {
  if (error.code !== "ENOENT") console.warn("[Display] Could not read saved brightness settings:", error.message);
}

export function getDisplayBrightnessSettings() {
  return { conversation, idle, camera };
}

export function getBrightnessForStatus(status: string, cameraMode = false): number {
  if (cameraMode || status === "camera") return camera;
  return status === "idle" ? idle : conversation;
}

export function setConversationBrightness(percent: number): number {
  if (!validBrightness(percent)) throw new RangeError("Brightness must be an integer from 1 to 100");
  if (percent === conversation) return conversation;
  const temp = `${settingsFile}.tmp-${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify({ conversation: percent }) + "\n", { mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(temp, settingsFile);
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
  conversation = percent;
  return conversation;
}

export function adjustConversationBrightness(delta: number): number {
  if (!Number.isInteger(delta) || delta < -100 || delta > 100) {
    throw new RangeError("Brightness adjustment must be an integer from -100 to 100");
  }
  return setConversationBrightness(Math.max(1, Math.min(100, conversation + delta)));
}
