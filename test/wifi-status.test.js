const assert = require("node:assert/strict");
const dns = require("node:dns");
const fs = require("node:fs");
const os = require("node:os");
const { test } = require("node:test");

const displayPath = require.resolve("../dist/device/display");
require.cache[displayPath] = { exports: { display() {} } };
const { getWifiSignalLevel } = require("../dist/status/wifi-status");
delete require.cache[displayPath];

const address = { family: "IPv4", internal: false, address: "192.168.100.5" };

function simulate(t, interfaces, { quality = 0, carrier = "1", dnsOk = false } = {}) {
  t.mock.method(os, "networkInterfaces", () => interfaces);
  t.mock.method(fs, "readFileSync", path => {
    if (path === "/proc/net/wireless") return `header\nheader\nwlan0: 0000 ${quality}. -60.\n`;
    if (path === "/sys/class/net/wlan0/carrier" && carrier !== null) return carrier;
    throw new Error("unavailable");
  });
  return t.mock.method(dns, "lookup", (_, cb) => cb(dnsOk ? null : new Error("offline")));
}

test("WLAN with a LAN address and no signal data does not need DNS", async t => {
  const lookup = simulate(t, { wlan0: [address] });
  assert.equal(await getWifiSignalLevel(), 3);
  assert.equal(lookup.mock.callCount(), 0);
});

test("measured signal takes precedence over LAN address", async t => {
  simulate(t, { wlan0: [address] }, { quality: 41 });
  assert.equal(await getWifiSignalLevel(), 2);
});

test("stale DHCP leases and unrelated interfaces do not imply Wi-Fi", async t => {
  simulate(t, { wlan0: [address], docker0: [address] }, { carrier: "0" });
  assert.equal(await getWifiSignalLevel(), 0);
});

test("link-local address alone does not imply connectivity", async t => {
  simulate(t, { wlan0: [{ ...address, address: "169.254.1.2" }] });
  assert.equal(await getWifiSignalLevel(), 0);
});

test("DNS fallback still works for other interfaces", async t => {
  simulate(t, { eth0: [address] }, { dnsOk: true });
  assert.equal(await getWifiSignalLevel(), 3);
});

test("a WLAN address remains usable when sysfs is unavailable", async t => {
  simulate(t, { wlan0: [address] }, { carrier: null });
  assert.equal(await getWifiSignalLevel(), 3);
});
