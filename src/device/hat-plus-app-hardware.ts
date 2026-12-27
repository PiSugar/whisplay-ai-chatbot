import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { renderAppTone, type AppTone } from "./app-tone";
import { alsaOutputDevice } from "./audio-device";

export type { AppTone } from "./app-tone";

export interface AppHardwareCapabilities {
  led: boolean;
  button: boolean;
  gyroscope: boolean;
  magnetometer: boolean;
  speaker: boolean;
}

type Vector = { x: number; y: number; z: number };

export type AppMotionSample = {
  gyroscope: Vector | null;
  magnetometer: Vector | null;
};

export interface AppHardware {
  capabilities: () => AppHardwareCapabilities;
  canAcquire: () => boolean;
  setLed: (color: string | null) => void;
  startSensors: (sample: (data: AppMotionSample) => void) => (() => void) | undefined;
  playTone: (tone: AppTone, onFinished: (error: Error | null) => void) => () => void;
}

export const noAppHardware: AppHardwareCapabilities = {
  led: false, button: false, gyroscope: false, magnetometer: false, speaker: false,
};

export function hasHatPlusSpeaker(): boolean {
  return existsSync("/proc/asound/whisplaysound/pcm0p");
}

export function playHatPlusTone(
  tone: AppTone,
  onFinished: (error: Error | null) => void,
): () => void {
  const pcm = renderAppTone(tone);
  let inputError: Error | undefined;
  const child = execFile("aplay", [
    "-q", "-D", alsaOutputDevice, "-t", "raw", "-f", "S16_LE", "-r", "48000", "-c", "2",
  ], { timeout: pcm.length / 192 + 1500, killSignal: "SIGKILL", maxBuffer: 16_384 },
  error => onFinished(error ?? inputError ?? null));
  child.stdin?.on("error", error => { inputError = error; });
  child.stdin?.end(pcm);
  return () => { child.kill("SIGKILL"); };
}

export function detectHatPlusSensors() {
  const dev = "/sys/bus/i2c/devices/";
  const canReadBus = existsSync("/dev/i2c-1");
  return {
    gyroscope: canReadBus && existsSync(dev + "1-006b") && !existsSync(dev + "1-006b/driver"),
    magnetometer: canReadBus && existsSync(dev + "1-002c") && !existsSync(dev + "1-002c/driver"),
  };
}

export class HatPlusMotion {
  private worker?: ReturnType<typeof spawn>;

  start(sample: (data: AppMotionSample) => void): (() => void) | undefined {
    if (this.worker) {
      const worker = this.worker;
      let stopNext: (() => void) | undefined;
      const startNext = () => { stopNext = this.start(sample); };
      worker.once("close", startNext);
      return () => {
        worker.off("close", startNext);
        stopNext?.();
      };
    }
    const sensors = detectHatPlusSensors();
    if (!sensors.gyroscope && !sensors.magnetometer) return;
    const worker = spawn("python3", [
      resolve(__dirname, "../../python/hat-plus-sensors.py"),
      String(Number(sensors.gyroscope)), String(Number(sensors.magnetometer)),
    ], { stdio: ["pipe", "pipe", "pipe"] });
    this.worker = worker;
    let stopped = false;
    const lines = createInterface({ input: worker.stdout });
    lines.on("line", line => {
      if (stopped) return;
      try { sample(JSON.parse(line)); } catch { /* Ignore incomplete samples. */ }
    });
    worker.stdin.on("error", () => {});
    worker.stderr.on("data", data => console.warn(data.toString().trim()));
    worker.on("error", error => console.warn("[HatPlusSensors]", error.message));
    worker.on("close", () => {
      this.worker = undefined;
      if (!stopped) sample({ gyroscope: null, magnetometer: null });
    });
    return () => {
      stopped = true;
      worker.stdin.end();
    };
  }
}
