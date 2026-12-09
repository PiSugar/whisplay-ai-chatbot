import { execFile } from "node:child_process";
import { existsSync, readdirSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";

const DSI_DEVICES = "/sys/bus/mipi-dsi/devices";
const WHISPLAY_PLUS_PANEL_DRIVER = "panel-st7701p-pisugar";

function hasWhisplayPlusPanel(): boolean {
  try {
    return readdirSync(DSI_DEVICES).some(device => {
      try {
        return basename(readlinkSync(join(DSI_DEVICES, device, "driver"))) === WHISPLAY_PLUS_PANEL_DRIVER;
      } catch {
        // Unbound devices have no driver link.
        return false;
      }
    });
  } catch {
    return false;
  }
}

export function wakeScreen(): void {
  if (process.platform !== "linux" || !hasWhisplayPlusPanel()) return;

  const env = { ...process.env };
  env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid!()}`;
  // Match the kiosk's default Wayland socket when launched without a session environment.
  if (!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== "x11" &&
      existsSync(join(env.XDG_RUNTIME_DIR, "wayland-0"))) {
    env.WAYLAND_DISPLAY = "wayland-0";
  }
  if (!env.WAYLAND_DISPLAY && !env.DISPLAY) return;

  // A single modifier tap lets the desktop resume and restart its idle timer.
  const [command, ...args] = env.WAYLAND_DISPLAY
    ? ["wtype", "-k", "Shift_L"]
    : ["xdotool", "key", "Shift_L"];
  execFile(command, args, { env, timeout: 2000 }, error => {
    if (error) console.warn(`[Screen] Could not wake the desktop: ${error.message}`);
  });
}
