#!/usr/bin/env bash
# Lokální LLM pro kontinuální ticky DMApp asistenta — start/stop/status helper.
# Ollama serve běží na 127.0.0.1:11434 (OpenAI-compatible /v1), modely v ~/.ollama.
#
# Použití:
#   assistant/llm-local.sh start     # spustí server na pozadí (8k kontext)
#   assistant/llm-local.sh stop      # vypne server (uvolní VRAM)
#   assistant/llm-local.sh status    # stav + dostupné modely
#   assistant/llm-local.sh pull qwen3:4b   # stáhne další model
#
# V DMApp pak: Nastavení → AI ucho →
#   Tick endpoint URL: http://127.0.0.1:11434/v1
#   Tick endpoint API klíč: (prázdné)
#   Model pro kontinuální scany: gemma3:4b

set -e
OLLAMA_BIN="$HOME/Documents/DnD/llm-local/bin/ollama"
LOG=/tmp/ollama-serve.log

case "${1:-status}" in
  start)
    if curl -s --max-time 2 http://127.0.0.1:11434/api/version >/dev/null; then
      echo "už běží"; exit 0
    fi
    OLLAMA_CONTEXT_LENGTH=8192 OLLAMA_HOST=127.0.0.1:11434 nohup "$OLLAMA_BIN" serve > "$LOG" 2>&1 &
    for i in $(seq 1 20); do
      curl -s --max-time 1 http://127.0.0.1:11434/api/version >/dev/null && { echo "běží (log: $LOG)"; exit 0; }
      sleep 0.5
    done
    echo "server nenaběhl — viz $LOG" >&2; exit 1
    ;;
  stop)
    pkill -f "ollama serve" && echo "zastaven" || echo "neběžel"
    ;;
  pull)
    "$OLLAMA_BIN" pull "${2:?zadej model, např. qwen3:4b}"
    ;;
  status)
    if curl -s --max-time 2 http://127.0.0.1:11434/api/version >/dev/null; then
      echo "server: běží"
      "$OLLAMA_BIN" list 2>/dev/null || true
    else
      echo "server: neběží (start: assistant/llm-local.sh start)"
    fi
    ;;
esac
