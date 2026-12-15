import { readFileSync } from "node:fs";
import { arch, availableParallelism, cpus, freemem, loadavg, platform, release, totalmem, uptime } from "node:os";
import { performance } from "node:perf_hooks";
import { getPiSugarBattery } from "./battery";

type CpuCounters = { total: number; idle: number };
type CpuUtilization = { cpuPercent: number | null; cpuCorePercents: (number | null)[] };
let previousCpuSample: { at: number; counters: CpuCounters[]; utilization: CpuUtilization } | undefined;

function sampleCpuUtilization(processors: ReturnType<typeof cpus>): CpuUtilization {
  const at = performance.now();
  const previous = previousCpuSample;
  const comparable = previous?.counters.length === processors.length ? previous : undefined;
  if (comparable && at - comparable.at < 500) return comparable.utilization;

  const counters = processors.map(({ times }) => ({
    total: times.user + times.nice + times.sys + times.idle + times.irq,
    idle: times.idle,
  }));
  let totalTime = 0;
  let busyTime = 0;
  const cpuCorePercents = counters.map((counter, index) => {
    if (!comparable) return null;
    const before = comparable.counters[index];
    const total = counter.total - before.total;
    const idle = counter.idle - before.idle;
    if (total <= 0 || idle < 0 || idle > total) return null;
    const busy = total - idle;
    totalTime += total;
    busyTime += busy;
    return 100 * busy / total;
  });
  const utilization = { cpuPercent: totalTime ? 100 * busyTime / totalTime : null, cpuCorePercents };
  previousCpuSample = { at, counters, utilization };
  return utilization;
}

export function appSystemInfo() {
  const processors = cpus();
  const utilization = sampleCpuUtilization(processors);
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
    cpuModel: processors[0]?.model?.trim() || null,
    ...utilization,
    loadavg: loadavg(),
    uptimeSeconds,
    battery: getPiSugarBattery(),
    memoryTotalBytes: total, memoryFreeBytes: free, memoryAvailableBytes: available, memoryUsedBytes: total - available,
    memory: { total, free, available, used: total - available },
  };
}
