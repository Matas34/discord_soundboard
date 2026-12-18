# Soundboard

A private web soundboard for a Discord friend group. Members log in with
Discord, share one global sound library, and play sounds locally or broadcast
them to a shared listening room.

## Features

- Discord OAuth login restricted to one guild
- Global library; uploads are stripped of video and normalized to MP3
- After upload, a waveform clipping screen lets you preview and keep only the wanted part
- Limits: 10 minutes and 100 MB per upload, 45 seconds per saved clip
- One play button: local playback when not in the room, broadcast when joined
- Same sound restarts; different sounds overlap
- Shared perceptual volume curve with a persistent mute button
- Owners manage their sounds; admins can manage any sound
- Admin backup export/import

## Architecture

```text
Browser
  │  https://<machine>.<tailnet>.ts.net
  ▼
Tailscale Funnel (HTTPS)
  │  proxies to 127.0.0.1:3000
  ▼
Docker container
  ├─ Fastify API + Socket.IO room
  ├─ built React client
  └─ /data  ──bind mount──▶  ./data
```

- **Client:** React, Vite, Tailwind CSS.
- **Server:** Fastify, Socket.IO, Drizzle ORM, SQLite.
- **Media:** `ffmpeg` converts uploads to 48 kHz stereo MP3 at 160 kbps.
- **Hosting:** one Docker container on `127.0.0.1:3000`; Tailscale Funnel
  provides the public HTTPS URL without opening router ports.
- **State:** room presence is in memory and resets on container restart.
  SQLite and sounds persist in `./data`:

```text
data/
  app.db       SQLite database
  sounds/      normalized MP3 files
  tmp/         transient uploads/exports
  backups/     migration snapshots and CLI backups
```

## Setup

### 1. Discord application

Create an application in the [Discord Developer Portal](https://discord.com/developers/applications)
and open **OAuth2**. Add redirect URIs:

- Development: `http://localhost:3000/api/auth/callback`
- Production: `https://<machine>.<tailnet>.ts.net/api/auth/callback`

Copy the Client ID and Client Secret. The app requests `identify` and
`guilds.members.read`, and only allows members of `ALLOWED_GUILD_ID`.

### 2. Production environment

```bash
cp .env.example .env
openssl rand -hex 32   # use as APP_SECRET
```

Set these values in `.env`:

```env
PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net
DISCORD_CLIENT_ID=...
DISCORD_CLIENT_SECRET=...
DISCORD_REDIRECT_URI=https://<machine>.<tailnet>.ts.net/api/auth/callback
APP_SECRET=...
```

No trailing slash on URLs. `ALLOWED_GUILD_ID`, `ADMIN_DISCORD_IDS`, upload
limits (`MAX_UPLOAD_BYTES`, `MAX_SOURCE_DURATION_SECONDS`,
`MAX_OUTPUT_DURATION_SECONDS`), `COOKIE_SECURE=true`, and `TRUST_PROXY=true`
are prefilled in `.env.example`. `.env` is gitignored and excluded from the
Docker image.

### 3. Tailscale Funnel

1. Install Tailscale and log in to your personal tailnet.
2. In the admin console, enable **MagicDNS**, **HTTPS Certificates**, and
   **Funnel**.
3. Note the machine's `*.ts.net` hostname and use it in `.env` and Discord.
4. Allow your user to manage Funnel without `sudo`:

   ```bash
   sudo tailscale set --operator=$USER   # allow your user to run tailscale funnel/cert without sudo
   ```

   The start/stop scripts call `tailscale funnel` as your normal user. Without
   the operator setting, Tailscale rejects those changes with `access denied`.

The start script enables Funnel automatically. The first time, Tailscale may
ask you to approve Funnel in the browser.

### 4. Data directory

The start script creates `data/{sounds,tmp,backups}` automatically. The
container runs as the non-root `node` user with UID/GID `1000`. Bind mounts keep
the host's file ownership, so `data/` must be writable by UID 1000; otherwise
SQLite and uploaded sounds cannot be written:

```bash
mkdir -p data                       # create the data root if needed
sudo chown -R 1000:1000 data        # match the container's node user so it can write data
```

Existing `data/` contents are preserved.

## Running and stopping

```bash
./scripts/start.sh
./scripts/stop.sh
```

- `start.sh` builds and starts the container, waits for local health, then
  enables Funnel on port 3000. Use `SKIP_FUNNEL=1 ./scripts/start.sh` for
  local-only startup.
- `stop.sh` disables Funnel, then stops and removes the container. Data in
  `./data` is untouched. Use `KEEP_FUNNEL=1 ./scripts/stop.sh` to leave Funnel
  configured.

Funnel is disabled on stop so the public URL is not advertised while the app is
down.

`start.sh` checks Docker and Tailscale first. If either is not running, it
prints the exact `systemctl` command to run. After a reboot or `wsl --shutdown`:

```bash
sudo systemctl start docker tailscaled   # start the required services if they are down
./scripts/start.sh                       # build/start the app and enable Funnel
```

WSL must stay running, and the Windows host must stay awake/online, for the site
to remain reachable.

Manual commands:

```bash
docker compose logs -f app          # follow app logs (Ctrl+C to exit)
docker compose ps                   # show container status and health
curl http://127.0.0.1:3000/health   # check the app locally
tailscale funnel status             # show the public URL and proxy target
docker compose up -d --build        # rebuild and start the container in the background
docker compose down                 # stop and remove the container (data stays in ./data)
```

## Local development

```bash
cp .env.development.example .env.development
# Fill in DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, and APP_SECRET
npm install
npm run dev
```

Open <http://localhost:3000>. Vite on port 3000 proxies `/api` and `/socket.io`
to Fastify on port 3001.

Do not run `npm run dev` while the production container is using the same
`./data` directory.

Useful commands: `npm run build`, `npm run typecheck`, `npm test`,
`npm run backup`, and `npm run db:generate`.

## Backups

```bash
docker compose exec app node dist/server/backup.js
```

Admins can also download and import backups from the **Admin** page. To restore
manually, stop the app, replace the contents of `data/`, and start it again.

## Notes

- Only members of the configured Discord guild can log in; there is no public
  signup. Admins are configured via `ADMIN_DISCORD_IDS`.
- Uploads are streamed to disk, size/duration limited, and transcoded with
  `ffmpeg` inside the container. They stay as temporary drafts until a clip is
  confirmed, then the selected range is cut and added to the library.
- If Funnel returns `502`, check `docker compose ps`, local `/health`, and
  `tailscale funnel status`.
- If Tailscale says `access denied`, run
  `sudo tailscale set --operator=$USER` and retry.
