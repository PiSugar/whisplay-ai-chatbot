#!/bin/bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a
export APT_LISTCHANGES_FRONTEND=none
export UCF_FORCE_CONFOLD=1
export NVM_DIR="/home/pi/.nvm"

repo_dir="/home/pi/whisplay-ai-chatbot"
repo_url="${WHISPLAY_CHATBOT_REPO:-https://github.com/PiSugar/whisplay-ai-chatbot.git}"
repo_ref="${WHISPLAY_CHATBOT_REF:-master}"
repo_revision="${WHISPLAY_CHATBOT_REVISION:-$repo_ref}"
repo_version="${WHISPLAY_RELEASE_VERSION:-$repo_ref}"
npm_registry="${NPM_REGISTRY:-https://registry.npmjs.org}"
wifi_country="${WIFI_COUNTRY:-GB}"
image_model="${WHISPLAY_IMAGE_MODEL:-hat}"

install_networkmanager_polkit_rule() {
  install -d -m 0755 /etc/polkit-1/rules.d
  cat > /etc/polkit-1/rules.d/49-whisplay-networkmanager.rules <<'EOF'
polkit.addRule(function(action, subject) {
  if (action.id.indexOf("org.freedesktop.NetworkManager.") === 0 && subject.isInGroup("netdev")) {
    return polkit.Result.YES;
  }
});
EOF
  chmod 0644 /etc/polkit-1/rules.d/49-whisplay-networkmanager.rules
  test -f /etc/polkit-1/rules.d/49-whisplay-networkmanager.rules
}

apt-get update
apt-get install -y \
  alsa-utils \
  bluez \
  build-essential \
  curl \
  device-tree-compiler \
  dkms \
  ffmpeg \
  git \
  i2c-tools \
  jq \
  libasound2-plugins \
  libdbus-1-3 \
  libsox-fmt-mp3 \
  mpg123 \
  python3-dev \
  python3-lgpio \
  python3-libgpiod \
  python3-pygame \
  python3-pip \
  python3-spidev \
  raspi-config \
  rfkill \
  sox \
  sudo \
  unzip \
  xz-utils \
  libcairo2 \
  libcairo2-dev

if command -v raspi-config >/dev/null 2>&1; then
  if [ "$image_model" = hat ]; then
    raspi-config nonint do_spi 0
  fi
  raspi-config nonint do_wifi_country "$wifi_country" || true
fi

# Ensure Wi-Fi is enabled at image build time for sugar-wifi-conf BLE provisioning path.
boot_config="/boot/firmware/config.txt"
if [ ! -f "$boot_config" ]; then
  boot_config="/boot/config.txt"
fi
if [ -f "$boot_config" ]; then
  sed -i'' '/^[[:space:]]*dtoverlay=disable-wifi[[:space:]]*$/d' "$boot_config"
fi
# Both images configure their board's overlay explicitly.
printf '\n[all]\nforce_eeprom_read=0\n' >> "$boot_config"
rfkill unblock wifi || true

# Keep a baseline wpa_supplicant config present for non-NetworkManager flows.
mkdir -p /etc/wpa_supplicant
if [ ! -f /etc/wpa_supplicant/wpa_supplicant.conf ]; then
  cat > /etc/wpa_supplicant/wpa_supplicant.conf <<EOF
ctrl_interface=DIR=/run/wpa_supplicant GROUP=netdev
update_config=1
country=${wifi_country}
EOF
  chmod 600 /etc/wpa_supplicant/wpa_supplicant.conf
fi
mkdir -p /etc/systemd/system/multi-user.target.wants
ln -sf /etc/systemd/system/whisplay-expand-rootfs.service /etc/systemd/system/multi-user.target.wants/whisplay-expand-rootfs.service

if ! /usr/bin/node --version 2>/dev/null | grep -q '^v22\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! /usr/bin/node --version | grep -q '^v22\.'; then
  echo "Expected Node.js 22 at /usr/bin/node." >&2
  exit 1
fi

getent group netdev >/dev/null 2>&1 || groupadd -r netdev
usermod -aG netdev pi
install_networkmanager_polkit_rule

install_whisplay_daemon() {
  local whisplay_dir="/home/pi/Whisplay"
  local script daemon_unit
  for script in \
    "$whisplay_dir/daemon/install_whisplay_daemon_service.sh" \
    "$whisplay_dir/daemon/install.sh" \
    "$whisplay_dir/daemon/startup.sh" \
    "$whisplay_dir/script/install_whisplay_daemon_service.sh" \
    "$whisplay_dir/script/startup.sh"
  do
    if [ -f "$script" ]; then
      SUDO_USER=pi HOME=/home/pi bash "$script" || true
      break
    fi
  done

  for daemon_unit in /etc/systemd/system/whisplay-daemon.service /usr/lib/systemd/system/whisplay-daemon.service /lib/systemd/system/whisplay-daemon.service; do
    if [ -f "$daemon_unit" ]; then
      break
    fi
  done
  if [ ! -f "$daemon_unit" ]; then
    echo "whisplay-daemon.service was not installed" >&2
    return 1
  fi
  if ! grep -Eq '^SupplementaryGroups=([[:alnum:]_-]+[[:space:]]+)*netdev([[:space:]]|$)' "$daemon_unit"; then
    sed -i -E 's/^(SupplementaryGroups=.*)$/\1 netdev/' "$daemon_unit"
  fi
  ln -sf "$daemon_unit" /etc/systemd/system/multi-user.target.wants/whisplay-daemon.service

  if [ -f "$whisplay_dir/example/requirements.txt" ]; then
    pip3 install -r "$whisplay_dir/example/requirements.txt" --break-system-packages
  fi
}

case "$image_model" in
  hat)
    /usr/local/lib/whisplay-image/install-whisplay-driver.sh
    install_whisplay_daemon
    ;;
  hat-plus)
    apt-get install -y chromium wfplug-batt wtype xdotool python3-smbus
    /usr/local/lib/whisplay-image/install-whisplay-plus-driver.sh "$(dirname "$boot_config")"
    systemctl set-default graphical.target
    ;;
  *)
    echo "Unsupported Whisplay image model: $image_model" >&2
    exit 1
    ;;
esac

if [ ! -d "$repo_dir/.git" ]; then
  git clone "$repo_url" "$repo_dir"
fi

cd "$repo_dir"
git fetch --tags --force origin
git checkout --force "$repo_revision"
repo_revision="$(git rev-parse HEAD)"
chown -R pi:pi "$repo_dir"

if [ ! -f .env ]; then
  cp .env.template .env
fi
sed -i -E '/^[[:space:]]*#?[[:space:]]*WHISPLAY_HAT_MODEL=/d' .env
printf '\nWHISPLAY_HAT_MODEL=%s\n' "$image_model" >> .env
chown pi:pi .env

if [ "$image_model" = hat-plus ]; then
  sudo -u pi env HOME=/home/pi XDG_DESKTOP_DIR=/home/pi/Desktop bash scripts/install-hat-plus-desktop-shortcut.sh
  install -Dm 0644 /home/pi/Desktop/whisplay-ai-chatbot.desktop /usr/share/applications/whisplay-ai-chatbot.desktop

  # Native touch does not reliably generate GTK double-clicks. Keep the
  # Execute File prompt when a single tap activates the desktop launcher.
  sudo -u pi env HOME=/home/pi python3 - <<'PY'
from configparser import ConfigParser
from pathlib import Path

path = Path.home() / ".config/pcmanfm/default/pcmanfm.conf"
path.parent.mkdir(parents=True, exist_ok=True)
config = ConfigParser(interpolation=None)
config.optionxform = str
config.read(path, encoding="utf-8")
if not config.has_section("config"):
    config.add_section("config")
config["config"].update(single_click="1", quick_exec="0")
with path.open("w", encoding="utf-8") as output:
    config.write(output, space_around_delimiters=False)
PY

  python3 - <<'PY'
from configparser import ConfigParser
from pathlib import Path

# wf-panel-pi uses these defaults when the OS has no panel widget lists.
default_left = "smenu spacing0 spacing4 launchers spacing8 window-list"
default_right = (
    "tray power ejecter updater spacing2 connect spacing2 bluetooth spacing2 netman "
    "spacing2 volumepulse spacing2 clock spacing2 squeek"
)
path = Path("/etc/xdg/wf-panel-pi/wf-panel-pi.ini")
config = ConfigParser(interpolation=None)
config.optionxform = str
config.read(path, encoding="utf-8")
if not config.has_section("panel"):
    config.add_section("panel")

panel = config["panel"]
left = panel.get("widgets_left", default_left).split()
right = panel.get("widgets_right", default_right).split()
panel["widgets_left"] = " ".join(["batt", *(widget for widget in left if widget != "batt")])
panel["widgets_right"] = " ".join(widget for widget in right if widget != "batt")
path.parent.mkdir(parents=True, exist_ok=True)
with path.open("w", encoding="utf-8") as output:
    config.write(output, space_around_delimiters=False)
PY
fi

sudo -u pi touch use_npm
sudo -u pi env HOME=/home/pi npm config set registry "$npm_registry"
sudo -u pi env HOME=/home/pi npm install
sudo -u pi env HOME=/home/pi npm run build
chmod +x "$repo_dir/bin/whisplay"
ln -sf "$repo_dir/bin/whisplay" /usr/local/bin/whisplay

cd "$repo_dir/python"
pip3 install -r requirements.txt --break-system-packages

if [ ! -f NotoSansSC-Bold.ttf ]; then
  curl -fL -o NotoSansSC-Bold.ttf https://storage.whisplay.ai/whisplay-ai-chatbot/NotoSansSC-Bold.ttf
fi
if [ ! -f emoji_svg.zip ]; then
  curl -fL -o emoji_svg.zip https://storage.whisplay.ai/whisplay-ai-chatbot/emoji_svg.zip
fi
unzip -o emoji_svg.zip

cd "$repo_dir"

pisugar_installer="$(mktemp)"
curl -fsSL https://cdn.pisugar.com/release/pisugar-power-manager.sh -o "$pisugar_installer"
sed -i'' \
  -e '/^local_host=/d' \
  -e '/^local_ip=/d' \
  -e '/Now navigate to .*8421/d' \
  "$pisugar_installer"
pisugar_args=(-c release)
if [ -n "${WHISPLAY_PISUGAR_VERSION:-}" ]; then
  pisugar_args+=(--non-interactive --version "$WHISPLAY_PISUGAR_VERSION")
fi
bash "$pisugar_installer" "${pisugar_args[@]}"
rm -f "$pisugar_installer"

for service_defaults in /etc/default/pisugar-server /etc/default/pisugar-poweroff; do
  if [ -f "$service_defaults" ]; then
    sed -i'' -E "s/--model '.*'/--model 'PiSugar 3'/g" "$service_defaults"
  fi
done

ensure_pisugar_auth() {
  local config_path="$1"
  local config_dir
  local tmp_json
  config_dir="$(dirname "$config_path")"
  mkdir -p "$config_dir"
  if [ ! -f "$config_path" ]; then
    echo '{}' > "$config_path"
  fi

  tmp_json="$(mktemp)"
  if jq '. + {digest_auth: ["admin","admin"]}' "$config_path" > "$tmp_json"; then
    mv "$tmp_json" "$config_path"
  else
    rm -f "$tmp_json"
    cat > "$config_path" <<'EOF'
{"digest_auth":["admin","admin"]}
EOF
  fi
  chmod 600 "$config_path"
}

ensure_pisugar_auth /etc/pisugar-server/config.json
if [ -f /etc/pisugar/config.json ]; then
  ensure_pisugar_auth /etc/pisugar/config.json
fi

/usr/local/lib/whisplay-image/install-sugar-wifi-conf.sh
/usr/local/lib/whisplay-image/install-whisplay-u-boot.sh "$image_model"
/usr/local/lib/whisplay-image/install-pisugar-battery.sh

cat > /etc/systemd/system/chatbot.service <<'EOF'
[Unit]
Description=Chatbot Service
After=network.target sound.target
Wants=sound.target

[Service]
Type=simple
User=pi
Group=audio
SupplementaryGroups=audio video gpio
WorkingDirectory=/home/pi/whisplay-ai-chatbot
ExecStart=/bin/bash /home/pi/whisplay-ai-chatbot/run_chatbot.sh
Environment=PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin
Environment=HOME=/home/pi
Environment=XDG_RUNTIME_DIR=/run/user/1000
Environment=NODE_ENV=production
PrivateDevices=no
StandardOutput=append:/home/pi/whisplay-ai-chatbot/chatbot.log
StandardError=append:/home/pi/whisplay-ai-chatbot/chatbot.log
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

touch /home/pi/whisplay-ai-chatbot/chatbot.log
chown pi:pi /home/pi/whisplay-ai-chatbot/chatbot.log
mkdir -p /etc/systemd/system/multi-user.target.wants
# Start the app through the SPI launcher or the HAT+ desktop shortcut.
rm -f /etc/systemd/system/multi-user.target.wants/chatbot.service

if [ "$image_model" = hat ]; then
  cat > /etc/systemd/system/whisplay-chatbot-register.service <<'EOF'
[Unit]
Description=Register whisplay-ai-chatbot app to whisplay-daemon
After=whisplay-daemon.service network.target
Wants=whisplay-daemon.service

[Service]
Type=oneshot
User=pi
WorkingDirectory=/home/pi/whisplay-ai-chatbot
ExecStart=/usr/bin/node /home/pi/whisplay-ai-chatbot/scripts/register-whisplay-daemon-app.js
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
  ln -sf /etc/systemd/system/whisplay-chatbot-register.service /etc/systemd/system/multi-user.target.wants/whisplay-chatbot-register.service
fi

wifi_version="${WHISPLAY_WIFI_RELEASE:-}"
wifi_version="${wifi_version#download/}"
mkdir -p /etc/whisplay-image
cat > /etc/whisplay-image/basic-release <<EOF
WHISPLAY_RELEASE_VERSION=$repo_version
WHISPLAY_IMAGE_MODEL=$image_model
WHISPLAY_IMAGE_PROFILE=${WHISPLAY_IMAGE_PROFILE:-basic}
SUGAR_WIFI_CONFIG_VERSION=${wifi_version:-latest}
WHISPLAY_CHATBOT_REF=$repo_ref
WHISPLAY_CHATBOT_REVISION=$repo_revision
WHISPLAY_CHATBOT_REPO=$repo_url
EOF
