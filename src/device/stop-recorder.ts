import type { ChildProcess } from "node:child_process";

// A quick release can deliver SIGINT before SoX installs its signal handler.
// Retry once, then release ALSA even if the recorder remains stuck.
export function stopRecorder(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.killed) return;
  child.kill("SIGINT");
  const retry = setTimeout(() => child.kill("SIGINT"), 400);
  const force = setTimeout(() => child.kill("SIGKILL"), 1500);
  child.once("exit", () => {
    clearTimeout(retry);
    clearTimeout(force);
  });
}
