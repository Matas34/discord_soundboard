#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then
  echo "Missing .env. Create it first: cp .env.example .env" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed or not on PATH." >&2
  exit 1
fi

services_to_start=()

if ! docker info >/dev/null 2>&1; then
  services_to_start+=(docker)
fi

if [[ "${SKIP_FUNNEL:-0}" == "1" ]]; then
  manage_funnel=0
else
  manage_funnel=1
fi

if [[ "$manage_funnel" -eq 1 ]]; then
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "Tailscale CLI not found. Install Tailscale or run with SKIP_FUNNEL=1." >&2
    exit 1
  fi

  if ! tailscale status >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1 && ! systemctl is-active --quiet tailscaled; then
      services_to_start+=(tailscaled)
    else
      echo "Tailscale is not connected. Authenticate it with:" >&2
      echo "  sudo tailscale up" >&2
      exit 1
    fi
  fi
fi

if [[ ${#services_to_start[@]} -gt 0 ]]; then
  echo "Not running: ${services_to_start[*]}" >&2
  echo "Start the required services with:" >&2
  echo "  sudo systemctl start ${services_to_start[*]}" >&2
  exit 1
fi

echo "Preparing data directories..."
if ! mkdir -p data/{sounds,tmp,backups}; then
  echo "Could not create ./data directories." >&2
  echo "Fix ownership with: sudo chown -R 1000:1000 data" >&2
  exit 1
fi

echo "Building and starting the app container..."
docker compose up -d --build

echo "Waiting for the app to become healthy..."
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done

if [[ "$healthy" -ne 1 ]]; then
  echo "The app did not become healthy in time. Recent logs:" >&2
  docker compose logs --tail=40 app >&2 || true
  exit 1
fi

echo "Local health check passed: http://127.0.0.1:3000/health"

if [[ "$manage_funnel" -eq 0 ]]; then
  echo "Skipping Tailscale Funnel (SKIP_FUNNEL=1)."
else
  echo "Enabling Tailscale Funnel on port 3000..."
  if ! tailscale funnel --bg --yes 3000; then
    echo "The app is running, but Tailscale Funnel could not be enabled." >&2
    echo "Try: tailscale funnel --bg 3000" >&2
    echo "If access is denied: sudo tailscale set --operator=\$USER" >&2
    exit 1
  fi
  tailscale funnel status
fi
