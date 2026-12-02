import { readFileSync } from "node:fs";
import { arch, availableParallelism, cpus, freemem, loadavg, platform, release, totalmem, uptime } from "node:os";
import { getPiSugarBattery } from "./battery";

export function appSystemInfo() {
  const total = totalmem();
  const free = Math.min(total, freemem());
  let available = free;
  let board: string | null = null;
  let uptimeSeconds: number | null = null;
  try {
    uptimeSeconds = Math.floor(uptime());
  } catch { /* Some sandboxed hosts restrict the uptime syscall. */ }
  try {
    board = readFileSync("/proc/device-tree/model", "utf8").replace(/[^\x20-\x7e]/g, "").slice(0, 160);
  } catch { /* No device tree on this host. */ }
  try {
    const meminfo = readFileSync("/proc/meminfo", "utf8");
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
    if (match) available = Math.min(total, Number(match[1]) * 1024);
  } catch { /* Fall back to the portable free-memory counter. */ }
  return {
    board, platform: platform(), kernel: release(), architecture: arch(), cpuCount: availableParallelism(),
    cpuModel: cpus()[0]?.model?.trim() || null,
    loadavg: loadavg(),
    uptimeSeconds,
    battery: getPiSugarBattery(),
    memoryTotalBytes: total, memoryFreeBytes: free, memoryAvailableBytes: available, memoryUsedBytes: total - available,
    memory: { total, free, available, used: total - available },
  };
}
