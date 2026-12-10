#!/usr/bin/env bash
# DMApp AI assistant — one-time setup.
# Creates the python3.12 venv, installs sherpa-onnx, downloads the parakeet
# int8 model (~500 MB compressed) and the silero VAD model into
# ~/.config/dmapp/. Idempotent — safe to re-run.
set -euo pipefail

DM_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/dmapp"
VENV="$DM_CONFIG/assistant-venv"
MODELS="$DM_CONFIG/models"
MODEL_DIR="$MODELS/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
MODEL_TAR="sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"
MODEL_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$MODEL_TAR"
VAD_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"

echo "==> python3.12 venv: $VENV"
if ! command -v python3.12 >/dev/null; then
  echo "python3.12 není nainstalovaný — nainstaluj ho (sudo dnf install python3.12)" >&2
  exit 1
fi
[ -d "$VENV" ] || python3.12 -m venv "$VENV"
"$VENV/bin/pip" install --quiet --upgrade pip
"$VENV/bin/pip" install --quiet -r "$(dirname "$0")/requirements.txt"
echo "==> python deps ok"

mkdir -p "$MODELS"
if [ ! -f "$MODEL_DIR/encoder.int8.onnx" ]; then
  echo "==> stahuju parakeet int8 model (~500 MB)…"
  curl -fL --progress-bar -o "$MODELS/$MODEL_TAR" "$MODEL_URL"
  tar -xjf "$MODELS/$MODEL_TAR" -C "$MODELS"
  rm -f "$MODELS/$MODEL_TAR"
else
  echo "==> parakeet model už existuje"
fi

if [ ! -f "$MODELS/silero_vad.onnx" ]; then
  echo "==> stahuju silero VAD…"
  curl -fL --progress-bar -o "$MODELS/silero_vad.onnx" "$VAD_URL"
else
  echo "==> silero VAD už existuje"
fi

echo ""
echo "Hotovo. Ověření:"
echo "  $VENV/bin/python $(dirname "$0")/stt_sidecar.py \\"
echo "    --model-dir $MODEL_DIR \\"
echo "    --vad-model $MODELS/silero_vad.onnx"
echo ""
echo "V DMApp pak v tabu 🎙 AI ucho stiskni Poslouchat."
