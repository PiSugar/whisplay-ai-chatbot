import { display } from "../device/display";
import { getPiSugarBattery, piSugarMonitor } from "../device/battery";

/**
 * Connect to the battery service and forward level changes to the display
 * (with a colour that reflects how full the battery is).
 */
export function startBatteryStatus(): typeof piSugarMonitor {
  const battery = piSugarMonitor;
  let managerLevel: number | undefined;
  let previousLevel: number | undefined;
  let previousCharging = false;
  const refresh = () => {
    const snapshot = getPiSugarBattery();
    const level = snapshot?.level ?? managerLevel;
    const charging = snapshot?.charging === true;
    if (level === previousLevel && charging === previousCharging) return;
    previousLevel = level;
    previousCharging = charging;
    if (level === undefined) {
      display({ battery_charging: charging });
      return;
    }
    const color = level <= 10 ? "#ff0000" : level <= 30 ? "#ff7700" : "#34d351";
    display({ battery_level: level, battery_color: color, battery_charging: charging });
  };
  battery.addListener("batteryLevel", (data: number) => {
    managerLevel = data;
    refresh();
  });
  battery.connect().catch(() => {
    console.log("Failed to reconnect to battery service.");
  });
  refresh();
  setInterval(refresh, 5000).unref();
  return battery;
}
