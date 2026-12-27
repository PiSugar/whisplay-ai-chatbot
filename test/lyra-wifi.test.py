"""Exercise Lyra antenna selection and Wi-Fi recovery without board hardware."""
from pathlib import Path
import subprocess
import tempfile
import unittest


SERVICE = Path(__file__).resolve().parents[1] / "packaging/lyra/S99whisplay-wifi"
MOCKS = r"""
flock() { return 0; }
logger() { echo "$*"; }
timeout() { shift; "$@"; }
ip() {
    [ "$event" = no_route ] || echo "default via $router proto dhcp"
}
wpa_cli() {
    if [ "$3" = reassociate ]; then echo OK; return; fi
    echo "wpa_state=$state"
    echo "bssid=$ap"
    echo "ip_address=$address"
}
arping() {
    echo "probe $9"
    case "$event" in
        ok) return 0 ;;
        error) return 2 ;;
        switch) ap=bb ;;
    esac
    return 1
}
tick=0
sleep() {
    read -r event || return 1
    tick=$((tick + 15))
    echo "$tick.00 0" > uptime
    state=COMPLETED ap=aa address=192.168.1.2 router=192.168.1.1
    case "$event" in
        scan) state=SCANNING ;;
        no_ip) address= ;;
        roam) ap=bb ;;
        dhcp) address=192.168.1.3 ;;
        route) router=192.168.1.254 ;;
    esac
}
"""


class AntennaTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.model = self.root / "model"
        self.model.write_bytes(b"Luckfox Lyra Zero W\0")
        self.gpio = self.root / "gpio55"
        service = SERVICE.with_name("S34lyra-antenna").read_text()
        self.script = service.replace("/proc/device-tree/model", "./model").replace(
            "/sys/class/gpio/", "./"
        )

    def invoke(self, action, expected=0):
        result = subprocess.run(["sh", "-c", self.script, "antenna", action],
                                cwd=self.root, text=True, capture_output=True)
        self.assertEqual(result.returncode, expected, result.stderr)

    def test_export_and_repeated_start_then_stop(self):
        # Regular files cannot create sysfs entries on export. Fail safely
        # until the simulated kernel provides the GPIO and its readback.
        self.invoke("start", 1)
        self.assertEqual((self.root / "export").read_text(), "55\n")
        self.gpio.mkdir()
        (self.gpio / "active_low").write_text("0\n")
        (self.gpio / "value").write_text("1\n")
        self.invoke("start")
        self.invoke("start")
        self.assertEqual((self.gpio / "direction").read_text(), "high\n")
        self.invoke("stop")
        self.assertEqual((self.gpio / "direction").read_text(), "in\n")
        self.assertEqual((self.root / "unexport").read_text(), "55\n")

    def test_other_boards_leave_gpio_untouched(self):
        self.model.write_bytes(b"Luckfox Lyra Ultra W\0")
        self.gpio.mkdir()
        self.invoke("start")
        self.invoke("stop")
        self.assertFalse((self.gpio / "direction").exists())
        self.assertFalse((self.root / "unexport").exists())

    def test_failed_readback_is_reported(self):
        self.gpio.mkdir()
        (self.gpio / "active_low").write_text("0\n")
        (self.gpio / "value").write_text("0\n")
        self.invoke("start", 1)


class WifiTests(unittest.TestCase):
    def simulate(self, events):
        script = SERVICE.read_text().replace("/proc/uptime", "uptime")
        script = script.replace("/run/whisplay-wifi.lock", "wifi.lock")
        with tempfile.TemporaryDirectory() as tmp:
            result = subprocess.run(
                ["sh", "-c", MOCKS + script, "wifi", "run"],
                cwd=tmp, input="\n".join(events.split()) + "\n",
                text=True, capture_output=True, timeout=10, check=True,
            )
        self.assertEqual(result.stderr, "")
        return result.stdout

    def test_incomplete_links_are_skipped(self):
        self.assertEqual(self.simulate("scan no_ip no_route"), "")

    def test_transient_failure_or_link_change_resets_count(self):
        for event in ("ok", "scan", "error", "roam", "dhcp", "route", "no_route", "switch"):
            with self.subTest(event=event):
                self.assertNotIn("Reassociate", self.simulate(f"fail fail {event} fail fail"))

    def test_three_failures_then_recovery(self):
        output = self.simulate("fail fail fail ok ok")
        self.assertEqual(output.count("probe 192.168.1.1"), 5)
        self.assertEqual(output.count("Reassociate: OK"), 1)
        self.assertEqual(output.count("reachable again"), 1)

    def test_retry_after_two_minutes(self):
        self.assertEqual(self.simulate("fail " * 10).count("Reassociate: OK"), 1)
        self.assertEqual(self.simulate("fail " * 11).count("Reassociate: OK"), 2)


if __name__ == "__main__":
    unittest.main()
