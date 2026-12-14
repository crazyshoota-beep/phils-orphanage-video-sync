# Phils Orphanage Video Sync

Watch YouTube together in synced rooms. It runs on a Cloudflare Worker, with one Durable Object per room, and fits within the free plan.

## Features
- Rooms with shareable links (`/r/creaky-attic-42`)
- Synced play, pause and seek, with drift correction and clock sync
- Plays YouTube links and **direct links** to media files (mp4, webm, mp3, wav, ogg, m4a, flac) on any web server
- Rooms are permanent, like Discord channels: the playlist is a library that stays in the room, and the warden stays the warden even when offline
- Playlist: add, play now, drag to reorder, remove; plays through in order
- When no warden or mod is online, the first person in the room is temporarily "in charge" of playback (play, pause, scrub, pick from the playlist)
- Chat with history (the last 60 messages)
- A host ("the warden") who can lock playback so only they control it, and can hand host to someone else
- Host passes to the next person automatically when the warden leaves
- Moderation (click a person in the list):
  - The room's creator is its **owner** and always has full powers.
  - The warden/owner can make or remove **moderators** and hand over warden.
  - Warden, owner and mods can **remove** (kick) or **ban** people. Mods can't remove other mods.
  - Bans stick to the account. The banned list, with **unban** buttons, is in the ⚙ menu.
- Accounts:
  - Everyone starts as a guest automatically (cookie, nothing to fill in)
  - **Username + password** accounts are stored on Cloudflare, so they work on any phone or PC
  - **Sign in with Discord** (optional, see below)
  - Profile page (`/me`) with My Rooms, Settings (name, colour with live preview) and Account tabs

## How accounts are stored
- Each account is its own Durable Object (`User`) holding the profile and the room history.
- Passwords are hashed with PBKDF2-SHA256 (100,000 rounds, random salt) and never stored as plain text.
- Sessions use a signed, HttpOnly cookie. The signing key is generated once and kept in a Durable Object. You can set your own with `npx wrangler secret put SESSION_SECRET`.
- There's no "forgot password" because there's no email. You (the admin) can reset someone's password by deleting their login and having them create the account again. Discord sign-in avoids passwords altogether.

## Turning on "Sign in with Discord"
1. Go to https://discord.com/developers/applications and click **New Application**. Name it "Phils Orphanage Video Sync".
2. Open **OAuth2**:
   - Copy the **Client ID**.
   - Click **Reset Secret** and copy the **Client Secret**.
   - Under **Redirects**, add `https://<your-site>/api/auth/discord/callback` (for example `https://phils-orphanage-video-sync.<you>.workers.dev/api/auth/discord/callback`).
3. In the Cloudflare dashboard, open the Worker's **Settings → Variables and Secrets** and add `DISCORD_CLIENT_ID` as **Text**.
4. On the same page, add `DISCORD_CLIENT_SECRET` as a **Secret**.
5. Redeploy. The Discord button appears in the account menu and on the Account tab.

## Rooms and roles
- **Everyday rooms** (Create Room): temporary. They stay open while the warden or any mod is in them, and close for good 5 minutes after the last one leaves.
- **Saved rooms**: permanent rooms made by *room makers*. They're listed on the home page.
- **Official rooms**: permanent rooms made by site admins, with their own theme.
- **Site admins** are set by Discord username in `ADMIN_DISCORD` (src/index.js), or with an `ADMINS` variable in Cloudflare (comma-separated Discord usernames, or `user:name` for site-username accounts). Admins are wardens in every room and get an **Admin** tab on their profile, where they can make people room makers and delete rooms.
- **Themes**: each device picks Phil's Orphanage or Int'l Chicken HQ (profile → Settings). Official rooms use the theme picked when they were created. Themes are defined in `THEMES` in public/app.js.

## Project layout
```
src/index.js      Worker + Room Durable Object (WebSocket hibernation API)
public/           Static site (index.html, style.css, app.js, logo.png)
wrangler.jsonc    Cloudflare config
```

## Run locally
```bash
npm install
npx wrangler dev
# open http://localhost:8787
```

## Deploy option A: from your PC
```bash
npm install
npx wrangler login
npx wrangler deploy
```
You'll get a URL like `https://phils-orphanage-video-sync.<you>.workers.dev`.

## Deploy option B: from GitHub (auto-deploys on every push)
1. Create a new GitHub repo and push this folder to it.
2. In the Cloudflare dashboard, go to **Workers & Pages → Create → Import a repository** and pick the repo.
3. Leave the build command empty. The deploy command is `npx wrangler deploy`.
4. Save and deploy. Every push to `main` redeploys automatically.

To use your own domain, open the Worker and go to **Settings → Domains & Routes → Add custom domain**.

## Notes
- Video titles come from YouTube's oEmbed endpoint and are looked up by the Worker.
- An empty room pauses itself and remembers where it was, so the next person picks up from there.
- Some videos have embedding disabled by the uploader. Those won't play in any embed, including this one.
