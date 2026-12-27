"""Run the Lyra service loop against simulated Wi-Fi and monotonic time."""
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
