import { connect, Socket } from "net";
import { EventEmitter } from "events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type PiSugarBatteryInfo = { model: string; level: number | null; charging: boolean | null };

const pollIntervalMs = 5000;
const telemetryKeys = ["model", "battery", "battery_charging", "battery_power_plugged", "battery_allow_charging"];
const telemetryQuery = telemetryKeys.map(key => `get ${key}\n`).join("");

function piSugarModel(value?: string): string | undefined {
  return value && /^PiSugar\s*[23](?:[ -][a-z\d.+-]+)*$/i.test(value) ? value : undefined;
}

function batteryLevel(value?: string): number | null {
  if (!value?.trim()) return null;
  const level = Number(value);
  return Number.isFinite(level) && level >= 0 && level <= 100 ? Math.round(level) : null;
}

function booleanValue(value?: string): boolean | null {
  return value === "true" ? true : value === "false" ? false : null;
}

export function readPiSugarPowerSupply(root = "/sys/class/power_supply"): PiSugarBatteryInfo | null {
  let entries;
  try {
    entries = readdirSync(root);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const read = (key: string) => {
      try {
        return readFileSync(join(root, entry, key), "utf8").trim();
      } catch {
        return undefined;
      }
    };
    const model = piSugarModel(read("model_name"));
    if (!model || read("present") === "0") continue;
    const status = read("status");
    const charging = status === "Charging" ? true :
      status === "Discharging" || status === "Not charging" || status === "Full" ? false : null;
    return { model, level: batteryLevel(read("capacity")), charging };
  }
  return null;
}

class PiSugarBattery extends EventEmitter {
  private client: Socket | null = null;
  private connected = false;
  private interval: NodeJS.Timeout | null = null;
  private buffer = "";
  private readonly telemetry = new Map<string, { value: string; receivedAt: number }>();

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const client = this.client = connect(8423, "127.0.0.1", () => {
        console.log("Connected to battery service");
        this.connected = true;
        client.write(telemetryQuery);
        this.interval = setInterval(() => client.write(telemetryQuery), pollIntervalMs);
        resolve();
      });
      client.setEncoding("utf8").on("data", (data: string) => {
        const lines = (this.buffer + data).split("\n");
        this.buffer = (lines.pop() ?? "").slice(-1024);
        for (const line of lines) {
          const [key, value] = line.trim().split(/:\s*/, 2);
          if (value === undefined || !telemetryKeys.includes(key)) continue;
          this.telemetry.set(key, { value, receivedAt: Date.now() });
          if (key === "battery") {
            const level = batteryLevel(value);
            if (level !== null) this.emit("batteryLevel", level);
          }
        }
      });
      client.on("error", error => {
        console.error("Battery service error:", error.message);
        reject(error);
      });
      client.on("close", () => {
        this.connected = false;
        this.telemetry.clear();
        this.buffer = "";
        if (this.interval) clearInterval(this.interval);
        this.interval = null;
        if (this.client === client) this.client = null;
      });
    });
  }

  disconnect(): void {
    this.connected = false;
    this.client?.destroy();
  }

  snapshot(): PiSugarBatteryInfo | null {
    if (!this.connected) return null;
    const read = (key: string) => {
      const entry = this.telemetry.get(key);
      if (entry && Date.now() - entry.receivedAt <= pollIntervalMs * 3) return entry.value;
    };
    const model = piSugarModel(read("model"));
    const level = batteryLevel(read("battery"));
    if (!model || level === null) return null;
    let charging = booleanValue(read("battery_charging"));
    if (/^PiSugar\s*3/i.test(model)) {
      const plugged = booleanValue(read("battery_power_plugged"));
      const allowed = booleanValue(read("battery_allow_charging"));
      if (plugged === false || allowed === false || level === 100) charging = false;
      else if (plugged === true && allowed === true) charging = true;
    }
    return { model, level, charging };
  }
}

export const piSugarMonitor = new PiSugarBattery();
let cachedKernel: { readAt: number; value: PiSugarBatteryInfo | null } | undefined;

export function getPiSugarBattery(): PiSugarBatteryInfo | null {
  const now = Date.now();
  if (!cachedKernel || now - cachedKernel.readAt >= 1000) {
    cachedKernel = { readAt: now, value: readPiSugarPowerSupply() };
  }
  const kernel = cachedKernel.value;
  const manager = piSugarMonitor.snapshot();
  if (!kernel) return manager;
  if (!manager || manager.model !== kernel.model) return kernel;
  return { model: kernel.model, level: kernel.level ?? manager.level, charging: kernel.charging ?? manager.charging };
}
