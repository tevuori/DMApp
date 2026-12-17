#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" != "--install" ]]; then
  printf '%s\n' 'Usage: bash assistant/setup-llm.sh --install [--gemma]' 'Downloads pinned llama.cpp b12000 CUDA 12.8 and Qwen3 4B Q4_K_M (~2.5 GB download).' 'Optional --gemma additionally downloads Gemma 3 4B QAT (~2.3 GB; Gemma license applies).' 'Installs under ~/.local/share/dmapp; does not change system drivers or app settings.'
  exit 0
fi
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { printf '%s\n' 'This installer supports Linux x86_64 only. Configure an existing llama-server on other platforms.' >&2; exit 1; }
for tool in gh curl sha256sum tar; do command -v "$tool" >/dev/null || { printf 'Missing dependency: %s\n' "$tool" >&2; exit 1; }; done
root="${DMAPP_LLM_ROOT:-$HOME/.local/share/dmapp}"
mkdir -p "$root/downloads" "$root/llama" "$root/models"
release=b12000
runtime="llama-$release-bin-ubuntu-cuda-12.8-x64.tar.gz"
cudart="cudart-llama-$release-bin-ubuntu-cuda-12.8-x64.tar.gz"
verify() { printf '%s  %s\n' "$1" "$2" | sha256sum -c -; }
download_release() {
  local name="$1" checksum="$2"
  if [[ ! -f "$root/downloads/$name" ]]; then gh release download "$release" --repo ggml-org/llama.cpp --pattern "$name" --dir "$root/downloads"; fi
  verify "$checksum" "$root/downloads/$name"
}
download_release "$runtime" 8178178546e1a6613849bb949c7f6d7d5fb151f59943cc2b200c69842cc6b5ae
download_release "$cudart" f72bbfeaf9e62f3ccbfbecd7565b082f68db8b31215d0fd0d83ef7e8c2d7584a
if [[ ! -f "$root/llama/.dmapp-b12000" ]]; then
  [[ ! -e "$root/llama/llama-server" ]] || { printf '%s\n' 'Existing unrecognized runtime; choose a different DMAPP_LLM_ROOT rather than overwriting it.' >&2; exit 1; }
  tar -xzf "$root/downloads/$runtime" -C "$root/llama" --strip-components=1
  tar -xzf "$root/downloads/$cudart" -C "$root/llama" --strip-components=1
  touch "$root/llama/.dmapp-b12000"
fi
model="$root/models/Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
if [[ ! -f "$model" ]]; then
  curl --fail --location --retry 3 --continue-at - --output "$model.part" 'https://huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF/resolve/ae44f08e1392f39c0e474af10c3ff8355c8b6688/Qwen_Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
  verify 2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e "$model.part"
  mv -n "$model.part" "$model"
fi
verify 2fde00ce69dd4899c70d020845e2638353015bba0fdf161b3eb965f2bca4464e "$model"
printf 'Installed. Server: %s\nModel: %s\n' "$root/llama/llama-server" "$model"
if [[ "${2:-}" == "--gemma" ]]; then
  gemma="$root/models/gemma-3-4B-it-QAT-Q4_0.gguf"
  if [[ ! -f "$gemma" ]]; then
    curl --fail --location --retry 3 --continue-at - --output "$gemma.part" 'https://huggingface.co/lmstudio-community/gemma-3-4B-it-qat-GGUF/resolve/34701dc3de023d018ac5cc78e8b1af773cdf9936/gemma-3-4B-it-QAT-Q4_0.gguf'
    verify 89c167fc6dbe8e6a2e668b87b5789171a3e378e1914cb1580fb5317db82be46a "$gemma.part"
    mv -n "$gemma.part" "$gemma"
  fi
  verify 89c167fc6dbe8e6a2e668b87b5789171a3e378e1914cb1580fb5317db82be46a "$gemma"
  printf 'Optional Gemma model (Gemma license): %s\n' "$gemma"
fi
