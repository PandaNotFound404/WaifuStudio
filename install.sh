#!/usr/bin/env bash
# WaifuStudio — atajo de instalación para Linux.
#
# Uso:
#   ./install.sh                 instalación base (app + ComfyUI + nodos)
#   ./install.sh --all           base + modelos + LLM + visión
#   ./install.sh --models        añade los 3 checkpoints + RealESRGAN
#   ./install.sh --llm           añade llama.cpp CPU + Qwen3.5-9B
#   ./install.sh --vision        añade onnxruntime + WD14
#
# También acepta la forma antigua con variables:
#   WITH_LLM=1 ./install-linux.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  sed -n '2,13p' "$0"
  exit 0
fi

exec "$ROOT/install-linux.sh" "$@"
