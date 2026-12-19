#!/usr/bin/env bash
# ============================================================
# cli/commands.sh — Project-level commands
#   update, index-knowledge, configure, upgrade-env, help, version
# ============================================================

# ── update ───────────────────────────────────────────────────

cmd_update() {
  require_cmd git

  _bold "Updating whisplay-ai-chatbot..."
  cd "$PROJECT_ROOT"

  _bold "[1/2] Pulling latest code..."
  git pull --ff-only

  _bold "[2/2] Updating Node.js, installing dependencies and building..."
  bash "$PROJECT_ROOT/install_dependencies.sh" --build

  _green "✅ Project updated successfully!"
  echo ""
  _dim "Tip: Run 'whisplay upgrade-env' if new environment variables were added."
  echo ""
}

# ── index-knowledge ──────────────────────────────────────────

cmd_index_knowledge() {
  _bold "Indexing knowledge base..."
  cd "$PROJECT_ROOT"
  source ~/.bashrc 2>/dev/null || true
  pkg_run index-knowledge
  _green "✅ Knowledge base indexed."
}

# ── configure ────────────────────────────────────────────────

cmd_configure() {
  cd "$PROJECT_ROOT"
  source ~/.bashrc 2>/dev/null || true
  pkg_run configure-env
}

# ── camera ──────────────────────────────────────────────────

cmd_camera() {
  if [ "$#" -ne 1 ] || [ "$1" != diagnose ]; then
    echo "Usage: whisplay camera diagnose" >&2
    return 1
  fi
  require_cmd node
  require_cmd python3
  cd "$PROJECT_ROOT"
  node - <<'NODE'
require("dotenv").config({ quiet: true });
const { spawnSync } = require("node:child_process");
const result = spawnSync("python3", ["python/camera.py", "--diagnose"], { stdio: "inherit" });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
NODE
}

# ── upgrade-env ──────────────────────────────────────────────

cmd_upgrade_env() {
  cd "$PROJECT_ROOT"

  if [ ! -f .env ]; then
    _red "Error: .env file not found."
    echo "Please create a .env file first. Refer to .env.template for guidance."
    exit 1
  fi

  _bold "Upgrading .env to latest template..."
  source ~/.bashrc 2>/dev/null || true
  pkg_run upgrade-env
  _green "✅ .env file upgraded."
}

# ── help ─────────────────────────────────────────────────────

cmd_help() {
  _bold "whisplay v${VERSION} — Whisplay AI Chatbot CLI"
  echo ""
  echo "Usage: whisplay <command> [options]"
  echo ""
  echo "Commands:"
  echo "  plugin create              Create a new plugin from template"
  echo "  plugin install <url>       Install a plugin from GitHub"
  echo "  plugin remove  <name>      Remove an installed plugin"
  echo "  plugin update  <name>      Update a plugin (or --all)"
  echo "  plugin list                List installed plugins"
  echo "  service install            Install and configure chatbot startup"
  if [[ ${WHISPLAY_LUCKFOX_CHROOT:-} != 1 ]]; then
    echo "  service uninstall          Stop, disable and remove systemd service"
  fi
  echo "  service enable|disable     Enable or disable auto-start on boot"
  echo "  service start|stop|restart Control the running service"
  echo "  service status             Show service status"
  if [[ ${WHISPLAY_LUCKFOX_CHROOT:-} == 1 ]]; then
    echo "  update [bundle.tar.gz]     Apply an ARMv7 Luckfox bundle"
  else
    echo "  update                     Pull code, update Node.js, install deps & build"
  fi
  echo "  configure                  Interactively manage .env by category"
  echo "  camera diagnose            Check camera configuration and dependencies"
  echo "  index-knowledge            Index the knowledge base"
  echo "  upgrade-env                Upgrade .env to latest template"
  echo "  version                    Show version"
  echo "  help                       Show this help message"
  echo ""
  echo "Examples:"
  echo "  whisplay plugin install https://github.com/user/whisplay-plugin-azure-tts.git"
  echo "  whisplay plugin create"
  echo "  whisplay update"
  echo "  whisplay index-knowledge"
  echo ""
}

# ── version ──────────────────────────────────────────────────

cmd_version() {
  echo "whisplay v${VERSION}"
  # Show commit info if available
  if command -v git &>/dev/null && git -C "$PROJECT_ROOT" rev-parse --git-dir &>/dev/null; then
    local full
    full="$(git -C "$PROJECT_ROOT" describe --tags --long 2>/dev/null || true)"
    if [ -n "$full" ] && [[ "$full" == *-*-* ]]; then
      local commits_ahead
      commits_ahead="$(echo "$full" | sed 's/.*-\([0-9]*\)-g.*/\1/')"
      if [ "$commits_ahead" != "0" ]; then
        local short_hash
        short_hash="$(git -C "$PROJECT_ROOT" rev-parse --short HEAD 2>/dev/null)"
        _dim "(${commits_ahead} commits ahead of tag, ${short_hash})"
      fi
    fi
  fi
}
