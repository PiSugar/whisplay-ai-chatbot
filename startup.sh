#!/bin/bash
project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$project_root/scripts/luckfox-platform.sh"
if is_luckfox_buildroot; then
    exec bash "$project_root/scripts/luckfox-chroot.sh" node scripts/register-whisplay-daemon-app.js --require-daemon --autostart "$@"
fi


SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

configured_hat_model="${WHISPLAY_HAT_MODEL:-}"
if [ -z "$configured_hat_model" ] && [ -f "$SCRIPT_DIR/.env" ]; then
    configured_hat_model=$(grep -E '^[[:space:]]*WHISPLAY_HAT_MODEL[[:space:]]*=' "$SCRIPT_DIR/.env" | tail -n1 | cut -d'=' -f2- | tr -d '"' | xargs)
fi

hat_plus_detected=false
case "${configured_hat_model:-auto}" in
    hat-plus) hat_plus_detected=true ;;
    hat) hat_plus_detected=false ;;
    *)
        for dsi_status in /sys/class/drm/*DSI*/status /sys/class/drm/*dsi*/status; do
            if [ -r "$dsi_status" ] && grep -qi '^connected$' "$dsi_status"; then
                hat_plus_detected=true
                break
            fi
        done
        ;;
esac

# if graphical interface is enabled, ask user whether to disable graphical interface
if [ "$hat_plus_detected" = true ]; then
    echo "Detected Whisplay Hat Plus; keeping the graphical interface enabled for the DSI UI."
elif [ "$(systemctl get-default)" == "graphical.target" ]; then
    echo "Graphical interface is currently enabled."
    read -p "Disabling graphical interface is recommended for a headless setup. Do you want to disable the graphical interface? (y/n) " disable_gui
    if [[ "$disable_gui" == "y" ]]; then
        echo "Disabling graphical interface..."
        sudo systemctl set-default multi-user.target
        echo "Graphical interface disabled. You can re-enable it later with 'sudo systemctl set-default graphical.target'."
    else
        echo "Keeping graphical interface enabled."
    fi
else
    echo "Graphical interface is currently disabled."
fi

# Get user info
TARGET_USER=$(whoami)
USER_HOME=$HOME
TARGET_UID=$(id -u $TARGET_USER)

# Make sure we do not return roon (in case user called the script with sudo)
if [ "$TARGET_USER" == "root" ]; then
    echo "Error: Please run this script as your normal user (WITHOUT sudo)."
    echo "The script will ask for sudo permissions only when writing the service file."
    exit 1
fi

echo "----------------------------------------"
echo "Detected User: $TARGET_USER"
echo "Detected Home: $USER_HOME"
echo "Detected UID:  $TARGET_UID"

# Find Node bin
source "$SCRIPT_DIR/scripts/with-node.sh"
whisplay_require_node || exit 1
NODE_BIN=$(command -v node)
NODE_FOLDER=$(dirname "$NODE_BIN")
echo "Found Node at: $NODE_FOLDER"
echo "----------------------------------------"

if command -v systemctl >/dev/null 2>&1; then
    if systemctl is-active --quiet whisplay-daemon.service 2>/dev/null && [ -S /tmp/whisplay-daemon.sock ]; then
        echo "Detected whisplay-daemon.service on this system."
        echo "Registering whisplay-ai-chatbot and enabling daemon-managed boot autostart..."
        if ! (
            cd "$SCRIPT_DIR"
            "$NODE_BIN" scripts/register-whisplay-daemon-app.js --autostart
        ); then
            echo "Error: Failed to configure whisplay-daemon autostart."
            echo "Make sure whisplay-daemon includes app.autostart.set support."
            exit 1
        fi
        echo "Done! whisplay-ai-chatbot will be launched by whisplay-daemon on every boot."
        exit 0
    fi
    if systemctl list-unit-files | grep -q '^whisplay-daemon\.service'; then
        echo "Detected whisplay-daemon.service, but it is not currently available."
        echo "Start the daemon and run this script again:"
        echo "  sudo systemctl start whisplay-daemon.service"
        exit 1
    fi
fi

# Create the service file
echo "Creating systemd service file..."
sudo tee /etc/systemd/system/chatbot.service > /dev/null <<EOF
[Unit]
Description=Chatbot Service
After=network.target sound.target
Wants=sound.target

[Service]
Type=simple
User=$TARGET_USER
Group=audio
SupplementaryGroups=audio video gpio

# Use the dynamic Home Directory
WorkingDirectory=$USER_HOME/whisplay-ai-chatbot
ExecStart=/bin/bash $USER_HOME/whisplay-ai-chatbot/run_chatbot.sh

# Inject the dynamic Node path and dynamic User ID
Environment=PATH=$NODE_FOLDER:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin
Environment=HOME=$USER_HOME
Environment=XDG_RUNTIME_DIR=/run/user/$TARGET_UID
Environment=NODE_ENV=production

# Audio permissions
PrivateDevices=no

# Logs
StandardOutput=append:$USER_HOME/whisplay-ai-chatbot/chatbot.log
StandardError=append:$USER_HOME/whisplay-ai-chatbot/chatbot.log

Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

# ── Hat Plus kiosk service (DSI display) ─────────────────────────────────
# The sound card name is always whisplaysound, so identify Hat Plus by model/DSI.
if [ "$hat_plus_detected" = true ]; then
    echo ""
    echo "Setting up the Whisplay Hat Plus kiosk UI service..."

    # Ensure graphical target for Chromium kiosk
    if [ "$(systemctl get-default)" != "graphical.target" ]; then
        echo "Hat Plus requires graphical interface for DSI display kiosk."
        sudo systemctl set-default graphical.target
        echo "Graphical interface enabled."
    fi

    sudo tee /etc/systemd/system/whisplay-hat-plus-ui.service > /dev/null <<HATEOF
[Unit]
Description=Whisplay Hat Plus Kiosk UI
After=graphical.target chatbot.service
Wants=chatbot.service
PartOf=chatbot.service

[Service]
Type=simple
User=$TARGET_USER
Environment=DISPLAY=:0
Environment=WAYLAND_DISPLAY=wayland-0
Environment=XDG_RUNTIME_DIR=/run/user/$(id -u $TARGET_USER)
Environment=HOME=$USER_HOME
Environment=WHISPLAY_HAT_PLUS_PORT=17881
WorkingDirectory=$USER_HOME/whisplay-ai-chatbot
ExecStartPre=/bin/sleep 5
ExecStart=/bin/bash $USER_HOME/whisplay-ai-chatbot/scripts/start-hat-plus-ui.sh
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical.target
HATEOF

    sudo systemctl daemon-reload
    sudo systemctl enable whisplay-hat-plus-ui.service
    sudo systemctl restart whisplay-hat-plus-ui.service
    echo "Hat Plus kiosk UI service configured."
fi

# start the service
echo "Service file created. Reloading Systemd..."
sudo systemctl daemon-reload
sudo systemctl enable chatbot.service
sudo systemctl restart chatbot.service

echo "Done! Chatbot is starting..."
echo "Checking status..."
sleep 2
sudo systemctl status chatbot --no-pager
