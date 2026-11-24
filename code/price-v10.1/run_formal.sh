#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
python_bin="${PYTHON_BIN:-/mnt/workspace/price-venv/bin/python}"
export MERIDIAN_BACKEND=jax
export JAX_DEFAULT_MATMUL_PRECISION=highest
action="${1:-status}"
if [[ $# -gt 0 ]]; then shift; fi
case "$action" in
  start)
    root="$("$python_bin" -c 'from model.formal_run import DEFAULT_OUT; print(DEFAULT_OUT)')"
    args=("$@")
    for ((i=0; i<${#args[@]}; i++)); do
      case "${args[i]}" in
        --out) root="${args[i+1]:?--out 需要目录}" ;;
        --out=*) root="${args[i]#--out=}" ;;
      esac
    done
    mkdir -p "$root"
    nohup "$python_bin" -u -m model.formal_run run --device cuda --precision float32 \
      --work-dir /mnt/workspace/price-runtime "$@" >> "$root/supervisor.log" 2>&1 < /dev/null &
    printf '启动进程 PID=%s\n监控：bash run_formal.sh watch\n' "$!"
    ;;
  status|watch)
    exec "$python_bin" -u -m model.formal_run "$action" "$@"
    ;;
  foreground)
    exec "$python_bin" -u -m model.formal_run run --device cuda --precision float32 \
      --work-dir /mnt/workspace/price-runtime "$@"
    ;;
  *) printf '用法：bash run_formal.sh [start|status|watch|foreground]\n' >&2; exit 2 ;;
esac
