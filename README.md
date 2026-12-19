# Soundboard

A private web soundboard for a Discord friend group. Members log in with
Discord, share one global sound library, and play sounds automatically through
the Discord bot when they are in a voice channel, or locally in their browser
otherwise.

## Features

- Discord OAuth login restricted to one guild
- Global library; uploads are stripped of video and normalized to MP3
- After upload, a waveform clipping screen lets you preview and keep only the wanted part
- Limits: 10 minutes and 100 MB per upload, 45 seconds per saved clip
- One play button: plays through the Discord bot when you are in a voice channel, otherwise locally in your browser
- Simultaneous Discord playback: the bot mixes different sounds from multiple users; replaying the same sound restarts it
- Single bot voice channel at a time; the bot leaves once its channel is empty for the grace period or it is disconnected/kicked
- Local playback volume and mute (Discord output is controlled by each user's Discord volume)
- Owners manage their sounds; admins can manage any sound
- Admin backup export/import

## Architecture

```text
Browser
  │  HTTPS / Socket.IO (session cookie)
  ▼
Tailscale Funnel (HTTPS)
  │  proxies to 127.0.0.1:3000
  ▼
Docker container
  ├─ Fastify API + Socket.IO
  ├─ Discord bot (discord.js + @discordjs/voice)
  ├─ built React client
  └─ /data  ──bind mount──▶  ./data
```

- **Client:** React, Vite, Tailwind CSS.
- **Server:** Fastify, Socket.IO, Drizzle ORM, SQLite.
- **Discord bot:** runs inside the same Node process. On play, if the user is
  in a voice channel in `ALLOWED_GUILD_ID`, the bot joins lazily, decodes active
  sounds to 48 kHz stereo PCM with `ffmpeg`, mixes them into one stream, and
  sends it to Discord as Opus. Users not in a voice channel play locally in
  their browser. No database schema changes are needed.
- **Media:** `ffmpeg` converts uploads to 48 kHz stereo MP3 at 160 kbps.
- **Hosting:** one Docker container on `127.0.0.1:3000`; Tailscale Funnel
  provides the public HTTPS URL without opening router ports.
- **State:** the bot's Discord connection, claimed voice channel, and active
  mixer are in memory and reset on container restart. SQLite and sounds persist
  in `./data`:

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

### 2. Discord bot

Reuse the same application for the bot (no second Discord application is
needed):

1. Open the **Bot** tab, add a bot user if needed, and reset/copy the bot token.
2. Invite the bot to your Discord server with **View Channels**, **Connect**,
   and **Speak** permissions:

   ```text
   https://discord.com/oauth2/authorize?client_id=<DISCORD_CLIENT_ID>&scope=bot&permissions=3146752
   ```

3. Make sure the bot is a member of the server configured as
   `ALLOWED_GUILD_ID`. Only the non-privileged **Guilds** and **Guild Voice
   States** gateway intents are requested.

If `DISCORD_BOT_TOKEN` is left empty, the bot is disabled and sounds only play
locally in the browser. If the bot is configured but not ready, clicks fall
back to local browser playback with a warning.

### 3. Production environment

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
DISCORD_BOT_TOKEN=...
APP_SECRET=...
```

Optional bot settings (defaults shown):

```env
DISCORD_BOT_MAX_VOICES=16
DISCORD_BOT_EMPTY_CHANNEL_GRACE_SECONDS=10
```

- `DISCORD_BOT_MAX_VOICES` caps how many sounds the bot mixes simultaneously.
- `DISCORD_BOT_EMPTY_CHANNEL_GRACE_SECONDS` is how long the bot waits after the
  last human leaves its voice channel before leaving.

No trailing slash on URLs. `ALLOWED_GUILD_ID`, `ADMIN_DISCORD_IDS`, upload
limits (`MAX_UPLOAD_BYTES`, `MAX_SOURCE_DURATION_SECONDS`,
`MAX_OUTPUT_DURATION_SECONDS`), `COOKIE_SECURE=true`, and `TRUST_PROXY=true`
are prefilled in `.env.example`. `.env` is gitignored and excluded from the
Docker image.

### 4. Tailscale Funnel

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

### 5. Data directory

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
# Fill in DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, and APP_SECRET.
# Optionally set DISCORD_BOT_TOKEN to test Discord voice playback.
npm install
npm run dev
```

Open <http://localhost:3000>. Vite on port 3000 proxies `/api` and `/socket.io`
to Fastify on port 3001.

`ffmpeg` must be installed locally for uploads and Discord audio decoding.
Discord bot playback also requires outbound network access to Discord's
Gateway (WSS), REST API (HTTPS), and voice servers (UDP + WSS). The Docker
image already includes `ffmpeg` and uses the same environment variables.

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
- Playback routing is automatic. If the clicker is in a voice channel in the
  allowed guild, the sound goes to the bot; otherwise it plays in the browser.
- A single bot can only be connected to one voice channel per server. While it
  is in one channel, plays from other channels are rejected with the bot's
  current channel name. Once the channel is empty for the grace period (or the
  bot is kicked/disconnected), another channel can claim it. The bot leaves
  after the last human leaves, not after the sound finishes.
- Replaying the same sound restarts it from the beginning; different sounds
  from multiple users overlap and are mixed simultaneously. Deleting a sound
  stops it if it is currently playing through the bot.
- The web volume slider and mute button affect local browser playback only.
  Discord output volume is controlled per user in Discord. **Stop all** stops
  local audio and, if you are in the bot's channel, the bot's active sounds.
- If Funnel returns `502`, check `docker compose ps`, local `/health`, and
  `tailscale funnel status`.
- If Tailscale says `access denied`, run
  `sudo tailscale set --operator=$USER` and retry.
