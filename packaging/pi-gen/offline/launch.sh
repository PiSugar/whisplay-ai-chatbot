#!/bin/bash
set -euo pipefail

cd /home/pi/whisplay-ai-chatbot
# A fresh boot can start the launcher before Ollama has bound its HTTP port.
for ((attempt = 1; attempt <= 120; attempt++)); do
  if curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    if [ "${1:-}" = desktop ]; then
      exec bash scripts/launch-hat-plus-app.sh
    fi
    exec bash ./run_chatbot.sh
  fi
  sleep 1
done
echo "Ollama is unavailable on 127.0.0.1:11434" >&2
exit 1
