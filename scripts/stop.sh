#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "${KEEP_FUNNEL:-0}" == "1" ]]; then
  echo "Leaving Tailscale Funnel enabled (KEEP_FUNNEL=1)."
elif command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then
  funnel_status="$(tailscale funnel status 2>/dev/null || true)"
  if grep -q "Funnel on" <<<"$funnel_status"; then
    echo "Disabling Tailscale Funnel..."
    if ! tailscale funnel reset; then
      echo "Warning: failed to reset Tailscale Funnel." >&2
      echo "Run: tailscale funnel reset" >&2
    fi
  else
    echo "Tailscale Funnel is not enabled."
  fi
else
  echo "Tailscale is not running; skipping Funnel reset." >&2
fi

echo "Stopping the app container..."
docker compose down

echo "Stopped. Data in ./data was left untouched."
