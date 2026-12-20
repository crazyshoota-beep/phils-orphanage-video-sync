// Phils Orphanage Video Sync — Cloudflare Worker + Durable Object
// One Durable Object ("Room") per room code. It holds the playback state,
// the queue, chat history and who the host is, and relays updates over WebSockets.

import { DurableObject } from "cloudflare:workers";

const ROOM_RE = /^[a-z0-9-]{3,32}$/;
const CHAT_HISTORY = 60;
const MAX_QUEUE = 100;

// ---------- accounts: signed session cookie ----------
const COOKIE = "pov_session";
const COLORS = ["#c9b37e", "#c96a37", "#7fa35c", "#8fa8b8", "#b58bb0", "#d4d0be", "#c94d4d", "#6fb3a2"];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function makeName() {
  const a = ["Grubby", "Sooty", "Ragged", "Hungry", "Sneaky", "Dusty", "Scrappy", "Pale", "Quiet", "Lanky", "Muddy", "Shifty"];
  const b = ["Orphan", "Urchin", "Chimneysweep", "Ghost", "Waif", "Rascal", "Mouse", "Pickpocket", "Stray", "Ragamuffin"];
  return pick(a) + pick(b);
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let hmacKey = null;
async function getKey(env) {
  if (hmacKey) return hmacKey;
  // Use SESSION_SECRET if you set one; otherwise a random secret is created once and kept in a Durable Object.
  const secret = env.SESSION_SECRET || (await env.USERS.get(env.USERS.idFromName("__secret__")).getSecret());
  hmacKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return hmacKey;
}
async function sign(env, uid) {
  const sig = await crypto.subtle.sign("HMAC", await getKey(env), new TextEncoder().encode(uid));
  return `${uid}.${b64url(sig)}`;
}
async function readSession(env, request) {
  const raw = (request.headers.get("Cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const val = decodeURIComponent(raw.slice(COOKIE.length + 1));
  const i = val.lastIndexOf(".");
  if (i < 1) return null;
  const uid = val.slice(0, i);
  return (await sign(env, uid)) === val ? uid : null;
}
async function sessionCookie(env, url, uid) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${encodeURIComponent(await sign(env, uid))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`;
}
const userStub = (env, uid) => env.USERS.get(env.USERS.idFromName(uid));
const json = (data, init = {}) => new Response(JSON.stringify(data), { ...init, headers: { "Content-Type": "application/json", ...(init.headers || {}) } });
const discordEnabled = (env) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);

// ---------- username + password ----------
const USERNAME_RE = /^[a-z0-9_.-]{3,20}$/;
const PBKDF2_ITER = 100000; // the most Workers allows
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hashPassword(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITER }, key, 256);
  return { hash: hex(bits), salt: hex(salt) };
}
function sameHex(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
const loginStub = (env, username) => env.USERS.get(env.USERS.idFromName("login:" + username));

// ---------- site roles ----------
// Site admins, matched by Discord username (lowercase). More can be added with an ADMINS
// variable in Cloudflare (comma-separated Discord usernames).
const ADMIN_DISCORD = ["crazyshoota", "thephilosopher."];
const registry = (env) => env.REGISTRY.get(env.REGISTRY.idFromName("main"));
function isAdminProfile(env, p) {
  if (!p) return false;
  const extra = String(env.ADMINS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const discord = p.discord && String(p.discord.username || "").toLowerCase();
  if (discord && (ADMIN_DISCORD.includes(discord) || extra.includes(discord))) return true;
  // Site username accounts can be made admins too, written as "user:name" in ADMINS.
  return !!p.login && extra.includes("user:" + String(p.login).toLowerCase());
}
// Rights given with the Discord bot are stored by Discord user ID.
async function discordRole(env, profile) {
  const id = profile && profile.discord && profile.discord.id;
  return id ? await registry(env).discordRole(id) : null;
}
async function isAdminAsync(env, profile) {
  return isAdminProfile(env, profile) || (await discordRole(env, profile)) === "admin";
}
async function rolesFor(env, uid, profile) {
  const dr = await discordRole(env, profile);
  const admin = isAdminProfile(env, profile) || dr === "admin";
  const maker = admin || dr === "maker"; // given with /sync allow in Discord
  return { isAdmin: admin, isMaker: maker };
}
// Official rooms built into the site. Placeholders for now: each has its own colour; proper
// icons/backgrounds come later. They're created once, the first time the room list is loaded.
// This list's order is the order they show on the home page and in the drop-down.
const OFFICIAL_ROOMS = [
  { code: "youtube", name: "YouTube", accent: "#ff1e1e" },
  { code: "twitch", name: "Twitch", accent: "#9146ff" },
  { code: "rocket-league", name: "Rocket League", accent: "#1e90ff" },
  { code: "age-of-empires", name: "Age of Empires", accent: "#e0a52b" },
  { code: "world-of-warcraft", name: "World of Warcraft", accent: "#f8b700" },
  { code: "anime", name: "Anime", accent: "#ff5fc8" },
  { code: "entertainment", name: "Entertainment", accent: "#00d1b2" },
];
// Name for a direct link: the file's own name if it's a real name ("Holiday video.mp4"),
// otherwise "Direct link: website" (most direct links are long random codes).
// X (Twitter) posts: find the video file behind a post so it can be played (and synced) like a direct link.
// Tries X's embed data first, then the fxtwitter API as a backup. Returns {url, title, thumb} or {error}.
async function resolveXVideo(id, n) {
  const pick = (variants) => {
    const mp4 = (variants || []).filter((v) => /mp4/i.test(v.content_type || v.type || "") && (v.url || v.src));
    mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    return mp4.length ? mp4[0].url || mp4[0].src : null;
  };
  const tidy = (name, handle, text) => {
    let t = String(text || "").replace(/https?:\/\/t\.co\/\S+/g, "").replace(/\s+/g, " ").trim();
    if (t.length > 90) t = t.slice(0, 88).trimEnd() + "…";
    const who = name || (handle ? "@" + handle : "X");
    return t ? `${who} on X: ${t}` : `X video by ${handle ? "@" + handle : who}`;
  };
  let sawPost = false;
  try {
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
    const r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (r.ok) {
      const d = await r.json();
      if (d && d.__typename !== "TweetTombstone") {
        sawPost = true;
        const vids = (d.mediaDetails || []).filter((m) => m.type === "video" || m.type === "animated_gif");
        const m = vids[Math.min(n, vids.length - 1)] || vids[0];
        const url = m ? pick(m.video_info && m.video_info.variants) : d.video ? pick(d.video.variants) : null;
        if (url) return { url, title: tidy(d.user && d.user.name, d.user && d.user.screen_name, d.text), thumb: (m && m.media_url_https) || (d.video && d.video.poster) || null };
      }
    }
  } catch {}
  try {
    const r = await fetch(`https://api.fxtwitter.com/status/${id}`, { headers: { "User-Agent": "PhilsOrphanageVideoSync/1.0" } });
    if (r.ok) {
      const d = await r.json();
      const t = d && d.tweet;
      if (t) {
        sawPost = true;
        const vids = ((t.media && t.media.videos) || []).filter((v) => v.url);
        const v = vids[Math.min(n, vids.length - 1)] || vids[0];
        if (v) return { url: v.url, title: tidy(t.author && t.author.name, t.author && t.author.screen_name, t.text), thumb: v.thumbnail_url || null };
      }
    }
  } catch {}
  return { error: sawPost ? "That X post doesn't have a video in it." : "Couldn't get that X video. The post may be private, age-restricted or deleted." };
}

function directTitle(u) {
  let file = "";
  try { file = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || ""); } catch {}
  const base = file.replace(/\.(mp4|webm|mov|m4v|mkv|mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i, "");
  const hasExt = base !== file;
  const looksLikeName = hasExt && base.length >= 2 && base.length <= 60 && /[a-z]{3}/i.test(base) &&
    !/^[A-Za-z0-9_-]{20,}$/.test(base) && (base.match(/\d/g) || []).length < base.length / 2;
  const host = u.hostname.replace(/^www\./, "");
  return looksLikeName ? base.replace(/[_+]+/g, " ").trim().slice(0, 120) : `Direct link: ${host}`;
}

// Built-in pictures for official rooms (used until a creator uploads their own in Edit room).
const ROOM_ART = {
  youtube: { icon: "/rooms/youtube/icon.png", bg: "/rooms/youtube/bg.jpg" },
  twitch: { icon: "/rooms/twitch/icon.png", bg: "/rooms/twitch/bg.jpg" },
  anime: { icon: "/rooms/anime/icon.png", bg: "/rooms/anime/bg.jpg" },
  "age-of-empires": { icon: "/rooms/age-of-empires/icon.png", bg: "/rooms/age-of-empires/bg.jpg" },
  entertainment: { icon: "/rooms/entertainment/icon.png", bg: "/rooms/entertainment/bg.jpg" },
  "world-of-warcraft": { icon: "/rooms/world-of-warcraft/icon.png", bg: "/rooms/world-of-warcraft/bg.jpg" },
  "rocket-league": { icon: "/rooms/rocket-league/icon.png", bg: "/rooms/rocket-league/bg.jpg" },
};
async function ensureOfficialRooms(env) {
  const reg = registry(env);
  const done = (await reg.flag("official-v1")) ? ["rocket-league", "youtube", "twitch", "age-of-empires", "world-of-warcraft", "anime"] : [];
  const rooms = await reg.rooms();
  for (const o of OFFICIAL_ROOMS) {
    // Each official room is created once; if an admin deletes it later it stays deleted.
    if (done.includes(o.code) || (await reg.flag("seeded:" + o.code))) continue;
    await reg.setFlag("seeded:" + o.code);
    if (rooms[o.code]) continue;
    await env.ROOMS.get(env.ROOMS.idFromName(o.code)).init({ code: o.code, type: "official", name: o.name, theme: "", accent: o.accent, hostId: null });
    await reg.addRoom({ code: o.code, name: o.name, type: "official", theme: "", accent: o.accent, glow: 30, createdBy: "Video Sync", createdById: null, createdAt: Date.now() });
  }
}
const MAX_OFFICIAL = 10;
const IMG_LIMITS = { icon: 300 * 1024, bg: 1800 * 1024 }; // after the browser shrinks them
const slugify = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 22) || "room";

// Returns { uid, setCookie } — creates a guest account the first time someone visits.
async function ensureUser(env, request, url) {
  let uid = await readSession(env, request);
  if (uid) return { uid, setCookie: null };
  uid = "g_" + crypto.randomUUID();
  await userStub(env, uid).init({ name: makeName(), color: pick(COLORS) });
  return { uid, setCookie: await sessionCookie(env, url, uid) };
}

// ======================= Discord bot =======================
// Discord sends slash commands to /api/discord/interactions. Needs DISCORD_PUBLIC_KEY (Text) and
// DISCORD_BOT_TOKEN (Secret) in Cloudflare, plus DISCORD_CLIENT_ID (already set for sign-in).
const hexBytes = (h) => Uint8Array.from((h || "").match(/../g) || [], (x) => parseInt(x, 16));
async function verifyDiscord(request, env, body) {
  const sig = request.headers.get("X-Signature-Ed25519"), ts = request.headers.get("X-Signature-Timestamp");
  if (!sig || !ts || !env.DISCORD_PUBLIC_KEY) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexBytes(env.DISCORD_PUBLIC_KEY), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hexBytes(sig), new TextEncoder().encode(ts + body));
  } catch {
    try {
      const key = await crypto.subtle.importKey("raw", hexBytes(env.DISCORD_PUBLIC_KEY), { name: "NODE-ED25519", namedCurve: "NODE-ED25519" }, false, ["verify"]);
      return await crypto.subtle.verify("NODE-ED25519", key, hexBytes(sig), new TextEncoder().encode(ts + body));
    } catch { return false; }
  }
}
// flags: 64 = only the person sees it, 4 = no link preview cards
const reply = (content, ephemeral = true, noPreviews = false) => json({ type: 4, data: { content, flags: (ephemeral ? 64 : 0) | (noPreviews ? 4 : 0), allowed_mentions: { parse: [] } } });
const SYNC_COMMAND = {
  name: "sync", description: "Video Sync website controls",
  options: [
    { type: 1, name: "help", description: "Show all Video Sync commands" },
    { type: 1, name: "watch", description: "Start a watch room and post the link", options: [{ type: 3, name: "name", description: "Room name", required: false }] },
    { type: 1, name: "allow", description: "Let someone make permanent rooms", options: [{ type: 6, name: "user", description: "Who", required: true }] },
    { type: 1, name: "remove", description: "Take away someone's website rights", options: [{ type: 6, name: "user", description: "Who", required: true }] },
    { type: 1, name: "admin", description: "Make someone a website admin", options: [{ type: 6, name: "user", description: "Who", required: true }] },
    { type: 1, name: "list", description: "Who has website rights" },
    { type: 1, name: "rooms", description: "List permanent rooms" },
    { type: 1, name: "delete", description: "Delete a permanent room", options: [{ type: 3, name: "room", description: "Room code (from /sync rooms)", required: true }] },
  ],
};
async function registerCommands(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_CLIENT_ID) return { ok: false, error: "Add DISCORD_BOT_TOKEN in Cloudflare first." };
  const r = await fetch(`https://discord.com/api/v10/applications/${env.DISCORD_CLIENT_ID}/commands`, {
    method: "PUT", headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify([SYNC_COMMAND]),
  });
  return r.ok ? { ok: true } : { ok: false, error: `Discord said ${r.status}: ${(await r.text()).slice(0, 200)}` };
}
async function handleInteraction(request, env, url) {
  const body = await request.text();
  if (!(await verifyDiscord(request, env, body))) return new Response("Bad signature", { status: 401 });
  const i = JSON.parse(body);
  if (i.type === 1) return json({ type: 1 }); // Discord checking the endpoint
  if (i.type !== 2 || !i.data || i.data.name !== "sync") return reply("Unknown command.");
  const caller = (i.member && i.member.user) || i.user || {};
  const sub = (i.data.options || [])[0] || {};
  const opt = (n) => ((sub.options || []).find((o) => o.name === n) || {}).value;
  const reg = registry(env);
  const callerRole = await reg.discordRole(caller.id);
  const callerIsCreator = isAdminProfile(env, { discord: { username: caller.username } }); // you and Phil
  const callerIsAdmin = callerIsCreator || callerRole === "admin";
  const target = () => { const id = opt("user"); const u = (i.data.resolved && i.data.resolved.users && i.data.resolved.users[id]) || {}; return { id, username: u.username || id }; };
  const adminOnly = () => reply("Only the website admins can do that.");
  const site = url.origin;

  switch (sub.name) {
    case "help":
      return reply([
        "**Video Sync commands**",
        "`/sync watch [name]`: start a watch room and post the link (anyone)",
        "`/sync rooms`: list the permanent rooms (anyone)",
        "`/sync list`: who has website rights (anyone)",
        "`/sync help`: this list",
        "",
        "**Admins only**",
        "`/sync allow @user`: let someone make permanent rooms",
        "`/sync remove @user`: take their rights away",
        "`/sync admin @user`: make someone a website admin (creators only)",
        "`/sync delete <room code>`: delete a permanent room",
        "",
        `Website: ${site}`,
      ].join("\n"));
    case "watch": {
      const name = String(opt("name") || "").trim().slice(0, 40);
      const code = `${slugify(name || "watch")}-${Math.random().toString(36).slice(2, 6)}`;
      const link = `${site}/r/${code}` + (name ? `?name=${encodeURIComponent(name)}` : "");
      return reply(`🎬 **${name || "Watch room"}**, join here: ${link}\nWhoever opens it first is the warden.`, false);
    }
    case "allow": {
      if (!callerIsAdmin) return adminOnly();
      const t = target();
      const cur = await reg.discordRole(t.id);
      if (cur === "admin") return reply(`@${t.username} is already an admin.`);
      await reg.setDiscordRole(t.id, "maker", t.username, caller.username);
      return reply(`✅ @${t.username} can now make permanent rooms on ${site}. They just need to sign in with Discord.`);
    }
    case "remove": {
      if (!callerIsAdmin) return adminOnly();
      const t = target();
      if (isAdminProfile(env, { discord: { username: t.username } })) return reply("You can't remove a creator.");
      if ((await reg.discordRole(t.id)) === "admin" && !callerIsCreator) return reply("Only the creators can remove an admin.");
      await reg.setDiscordRole(t.id, null);
      // also clear any switch set on the website's Admin tab
      const users = await reg.users();
      for (const [uid, u] of Object.entries(users)) if (u.discordId === t.id) await reg.setMaker(uid, false);
      return reply(`🚫 @${t.username} no longer has website rights.`);
    }
    case "admin": {
      if (!callerIsCreator) return reply("Only the creators (crazyshoota and thephilosopher.) can make new admins.");
      const t = target();
      await reg.setDiscordRole(t.id, "admin", t.username, caller.username);
      return reply(`👑 @${t.username} is now a website admin.`);
    }
    case "list": {
      const d = await reg.discordRoles();
      const rows = Object.values(d).sort((a, b) => a.role.localeCompare(b.role)).map((r) => `• @${r.username}: ${r.role === "admin" ? "admin" : "can make rooms"}`);
      return reply(`**Creators:** @${ADMIN_DISCORD.join(", @")}\n` + (rows.length ? rows.join("\n") : "Nobody else has been given rights yet."));
    }
    case "rooms": {
      const rooms = Object.values(await reg.rooms());
      if (!rooms.length) return reply("No permanent rooms yet.");
      const rank = (r) => { const i = OFFICIAL_ROOMS.findIndex((o) => o.code === r.code); return i === -1 ? 999 : i; };
      rooms.sort((a, b) => (a.type === b.type ? rank(a) - rank(b) || a.name.localeCompare(b.name) : a.type === "official" ? -1 : 1));
      const line = (r) => `• [${r.name}](${site}/r/${r.code})` + (r.type === "official" ? "" : ` · by ${r.createdBy}`);
      const off = rooms.filter((r) => r.type === "official"), perm = rooms.filter((r) => r.type !== "official");
      const parts = [];
      if (off.length) parts.push("**Official rooms**", ...off.map(line));
      if (perm.length) parts.push("", "**Permanent rooms**", ...perm.map(line));
      parts.push("", "Delete one with `/sync delete <code>`: the code is the end of its link.");
      return reply(parts.join("\n"), true, true);
    }
    case "delete": {
      if (!callerIsAdmin) return adminOnly();
      const code = String(opt("room") || "").toLowerCase().trim();
      const rooms = await reg.rooms();
      if (!rooms[code]) return reply("No permanent room with that code. Use /sync rooms to see them.");
      if (rooms[code].type === "official" && !callerIsCreator) return reply("Only the creators can delete official rooms.");
      await env.ROOMS.get(env.ROOMS.idFromName(code)).closeRoom("An admin");
      await reg.removeRoom(code);
      return reply(`🗑️ Deleted **${rooms[code].name}**.`);
    }
  }
  return reply("Unknown command.");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ---- WebSocket: /api/room/<code>/ws ----
    const m = path.match(/^\/api\/room\/([^/]+)\/ws$/);
    if (m) {
      const code = decodeURIComponent(m[1]).toLowerCase();
      if (!ROOM_RE.test(code)) return new Response("Bad room code", { status: 400 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      const uid = await readSession(env, request);
      if (!uid) return new Response("Not signed in", { status: 401 });
      if (OFFICIAL_ROOMS.some((o) => o.code === code)) await ensureOfficialRooms(env); // make sure official rooms exist
      const user = userStub(env, uid);
      const profile = await user.getProfile();
      await user.visit(code);
      const headers = new Headers(request.headers);
      const admin = await isAdminAsync(env, profile);
      const maker = admin || (await rolesFor(env, uid, profile)).isMaker;
      const creator = isAdminProfile(env, profile);
      headers.set("X-User", encodeURIComponent(JSON.stringify({ id: uid, name: profile.name, color: profile.color, avatar: profile.avatar || null, admin, maker, creator })));
      headers.set("X-Room", code);
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(new Request(request, { headers }));
    }

    // ---- account API ----
    if (path === "/api/me") {
      const { uid, setCookie } = await ensureUser(env, request, url);
      const user = userStub(env, uid);
      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        await user.setProfile(body);
      }
      const profile = await user.getProfile();
      const guest = !profile.login && !profile.discord;
      if (!guest) await registry(env).touchUser(uid, { name: profile.name, discord: profile.discord ? profile.discord.username : null, discordId: profile.discord ? profile.discord.id : null, login: profile.login || null, color: profile.color, avatar: profile.avatar || null });
      const roles = await rolesFor(env, uid, profile);
      const siteRole = isAdminProfile(env, profile) ? "Creator" : roles.isAdmin ? "Admin" : roles.isMaker ? "Room maker" : "Member";
      return json({ id: uid, ...profile, guest, ...roles, siteRole, discordEnabled: discordEnabled(env), ...(roles.isAdmin ? { isCreator: isAdminProfile(env, profile) } : {}), ...(isAdminProfile(env, profile) ? { discordAppId: env.DISCORD_CLIENT_ID || null, botReady: !!(env.DISCORD_BOT_TOKEN && env.DISCORD_PUBLIC_KEY) } : {}) }, setCookie ? { headers: { "Set-Cookie": setCookie } } : {});
    }
    if (path === "/api/me/rooms") {
      const uid = await readSession(env, request);
      if (!uid) return json([]);
      const user = userStub(env, uid);
      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        if (body.forget) await user.forget(String(body.forget));
        if (body.seen && ROOM_RE.test(body.seen)) { await user.nameRoom(String(body.seen), String(body.name || "").slice(0, 40)); return json({ ok: true }); }
      }
      // History of every room this person has been in: live rooms are links, closed ones are kept as text.
      const rooms = await user.listRooms();
      const infos = await Promise.all(rooms.map((r) => env.ROOMS.get(env.ROOMS.idFromName(r.code)).getInfo().catch(() => ({}))));
      return json(rooms.map((r, i) => ({ ...r, name: infos[i].alive && infos[i].name ? infos[i].name : r.name || "", type: infos[i].type || "temp", alive: !!infos[i].alive })));
    }
    if (path === "/api/register" && request.method === "POST") {
      const uid = await readSession(env, request);
      if (!uid) return json({ error: "Refresh the page and try again." }, { status: 401 });
      const body = await request.json().catch(() => ({}));
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!USERNAME_RE.test(username)) return json({ error: "Usernames are 3–20 characters: letters, numbers, dots, dashes or underscores." }, { status: 400 });
      if (password.length < 8) return json({ error: "Use a password of at least 8 characters." }, { status: 400 });
      const user = userStub(env, uid);
      const profile = await user.getProfile();
      if (profile.login) return json({ error: "This account already has a username." }, { status: 400 });
      const { hash, salt } = await hashPassword(password);
      const ok = await loginStub(env, username).claimLogin({ uid, hash, salt });
      if (!ok) return json({ error: "That username is taken." }, { status: 409 });
      await user.setLogin(username, body.displayName !== false);
      return json({ ok: true });
    }
    if (path === "/api/login" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      const fail = json({ error: "Wrong username or password." }, { status: 401 });
      if (!USERNAME_RE.test(username) || !password) return fail;
      const login = loginStub(env, username);
      const rec = await login.getLogin();
      if (!rec) { await hashPassword(password); return fail; } // same timing as a real check
      const { hash } = await hashPassword(password, rec.salt);
      if (!sameHex(hash, rec.hash)) return fail;
      // Bring rooms from the guest account on this device into the real account.
      const guestUid = await readSession(env, request);
      if (guestUid && guestUid !== rec.uid && guestUid.startsWith("g_")) {
        const carry = await userStub(env, guestUid).exportData();
        await userStub(env, rec.uid).mergeRooms(carry.rooms);
      }
      return json({ ok: true }, { headers: { "Set-Cookie": await sessionCookie(env, url, rec.uid) } });
    }
    if (path === "/api/password" && request.method === "POST") {
      const uid = await readSession(env, request);
      if (!uid) return json({ error: "Not signed in." }, { status: 401 });
      const profile = await userStub(env, uid).getProfile();
      if (!profile.login) return json({ error: "This account has no password yet." }, { status: 400 });
      const body = await request.json().catch(() => ({}));
      const login = loginStub(env, profile.login);
      const rec = await login.getLogin();
      const { hash } = await hashPassword(String(body.current || ""), rec.salt);
      if (!sameHex(hash, rec.hash)) { return json({ error: "Your current password is wrong." }, { status: 401 }); }
      if (String(body.next || "").length < 8) return json({ error: "Use a new password of at least 8 characters." }, { status: 400 });
      await login.setPassword(await hashPassword(String(body.next)));
      return json({ ok: true });
    }
    // ---- Discord bot (slash commands) ----
    // X (Twitter) videos: X refuses to let other websites play its newer videos directly,
    // so the site passes them through itself. Only video.twimg.com files, with seeking (Range) support.
    if (path === "/api/xmedia" && (request.method === "GET" || request.method === "HEAD")) {
      let src;
      try { src = new URL(url.searchParams.get("u") || ""); } catch {}
      if (!src || src.protocol !== "https:" || src.hostname !== "video.twimg.com" || !/\.(mp4|m4a|webm)$/i.test(src.pathname)) return new Response("Not allowed", { status: 400 });
      const h = { "User-Agent": request.headers.get("User-Agent") || "Mozilla/5.0" };
      const range = request.headers.get("Range");
      if (range) h.Range = range;
      const r = await fetch(src.toString(), { method: request.method, headers: h, cf: { cacheEverything: true, cacheTtl: 86400 } });
      const out = new Headers();
      for (const k of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified", "etag"]) { const v = r.headers.get(k); if (v) out.set(k, v); }
      if (!out.has("accept-ranges")) out.set("accept-ranges", "bytes");
      out.set("Cache-Control", "public, max-age=86400");
      return new Response(r.body, { status: r.status, headers: out });
    }
    if (path === "/api/discord/interactions" && request.method === "POST") return handleInteraction(request, env, url);

    // ---- permanent rooms (official + saved) ----
    if (path === "/api/rooms" && request.method === "GET") {
      await ensureOfficialRooms(env);
      const list = Object.values(await registry(env).rooms());
      const infos = await Promise.all(list.map((r) => env.ROOMS.get(env.ROOMS.idFromName(r.code)).getInfo().catch(() => ({}))));
      const out = list.map((r, i) => ({ ...r, nowPlaying: infos[i].playing ? infos[i].title : null, viewers: infos[i].viewers || 0, name: infos[i].name || r.name, accent: infos[i].accent !== undefined ? infos[i].accent : r.accent, glow: infos[i].glow || r.glow || 30, icon: r.iconV ? `/api/img/${r.code}/icon?v=${r.iconV}` : (ROOM_ART[r.code] && r.type === "official" ? ROOM_ART[r.code].icon : null) }));
      const rank = (r) => { const i = OFFICIAL_ROOMS.findIndex((o) => o.code === r.code); return i === -1 ? 999 : i; };
      out.sort((a, b) => {
        if (a.type !== b.type) return a.type === "official" ? -1 : 1;
        if (a.type === "official") return rank(a) - rank(b) || a.name.localeCompare(b.name);
        return a.name.localeCompare(b.name);
      });
      return json(out);
    }
    if (path === "/api/rooms" && request.method === "POST") {
      const uid = await readSession(env, request);
      if (!uid) return json({ error: "Refresh and try again." }, { status: 401 });
      const profile = await userStub(env, uid).getProfile();
      const roles = await rolesFor(env, uid, profile);
      if (!roles.isMaker) return json({ error: "Only people added with the Discord bot can create permanent rooms." }, { status: 403 });
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
      if (!name) return json({ error: "Give the room a name." }, { status: 400 });
      const isCreator = isAdminProfile(env, profile);
      const type = body.official && isCreator ? "official" : "saved";
      if (type === "official") {
        const count = Object.values(await registry(env).rooms()).filter((r) => r.type === "official").length;
        if (count >= MAX_OFFICIAL) return json({ error: `There can be at most ${MAX_OFFICIAL} official rooms. Delete one first.` }, { status: 400 });
      }
      if (type === "saved" && !/^#[0-9a-f]{6}$/i.test(body.accent || "")) body.accent = "#00e5ff";
      const theme = type === "official" ? String(body.theme || "").slice(0, 40) : "";
      const accent = /^#[0-9a-f]{6}$/i.test(body.accent || "") ? body.accent.toLowerCase() : "";
      const code = `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}`;
      // Official rooms have no single warden (admins act as wardens there).
      await env.ROOMS.get(env.ROOMS.idFromName(code)).init({ code, type, name, theme, accent, hostId: type === "official" ? null : uid, hostName: profile.name });
      await registry(env).addRoom({ code, name, type, theme, accent, createdBy: profile.name, createdById: uid, createdAt: Date.now() });
      return json({ ok: true, code });
    }

    // ---- playback debug log (only while a room has debug turned on) ----
    const dl = path.match(/^\/api\/rooms\/([a-z0-9-]{3,32})\/debug$/);
    if (dl && request.method === "GET") {
      const text = await env.ROOMS.get(env.ROOMS.idFromName(dl[1])).getDebug();
      return new Response(text || "(empty)", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }

    // ---- official room images ----
    const im = path.match(/^\/api\/img\/([a-z0-9-]{3,32})\/(icon|bg)$/);
    if (im && request.method === "GET") {
      const img = await registry(env).getImage(im[1], im[2]);
      if (!img) return new Response("Not found", { status: 404 });
      return new Response(img.data, { headers: { "Content-Type": img.type, "Cache-Control": "public, max-age=31536000, immutable" } });
    }
    const up = path.match(/^\/api\/rooms\/([a-z0-9-]{3,32})\/(icon|bg)$/);
    if (up && (request.method === "POST" || request.method === "DELETE")) {
      const uid = await readSession(env, request);
      const profile = uid ? await userStub(env, uid).getProfile() : null;
      if (!uid || !isAdminProfile(env, profile)) return json({ error: "Only the creators can change official room images." }, { status: 403 });
      const [, code, kind] = up;
      const rooms = await registry(env).rooms();
      if (!rooms[code] || rooms[code].type !== "official") return json({ error: "That isn't an official room." }, { status: 400 });
      let version = 0;
      if (request.method === "POST") {
        const type = (request.headers.get("Content-Type") || "").split(";")[0];
        if (!/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: "Use a JPG, PNG or WebP image." }, { status: 400 });
        const data = await request.arrayBuffer();
        if (data.byteLength > IMG_LIMITS[kind]) return json({ error: `That image is too big (max ${Math.round(IMG_LIMITS[kind] / 1024)} KB).` }, { status: 400 });
        version = await registry(env).setImage(code, kind, data, type);
      } else {
        await registry(env).deleteImage(code, kind);
      }
      await env.ROOMS.get(env.ROOMS.idFromName(code)).setImageVersion(kind, version);
      return json({ ok: true, version });
    }

    // ---- admin ----
    if (path.startsWith("/api/admin/")) {
      const uid = await readSession(env, request);
      const profile = uid ? await userStub(env, uid).getProfile() : null;
      if (!uid || !(await isAdminAsync(env, profile))) return json({ error: "Admins only." }, { status: 403 });
      const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
      if (path === "/api/admin/users") {
        const users = await registry(env).users();
        const makers = await registry(env).makers();
        const dr = await registry(env).discordRoles();
        return json(Object.entries(users).map(([id, u]) => {
          const role = u.discordId && dr[u.discordId] ? dr[u.discordId].role : null;
          return { id, ...u, maker: !!makers[id] || role === "maker", admin: role === "admin" || isAdminProfile(env, { discord: u.discord ? { username: u.discord } : null, login: u.login }) };
        }).sort((a, b) => b.lastSeen - a.lastSeen));
      }
      if (path === "/api/admin/maker") {
        const id = String(body.id || "");
        await registry(env).setMaker(id, !!body.on);
        // Keep the bot's list in step for Discord users.
        const u = (await registry(env).users())[id];
        if (u && u.discordId) await registry(env).setDiscordRole(u.discordId, body.on ? "maker" : null, u.discord, profile.name);
        return json({ ok: true });
      }
      if (path === "/api/admin/rights") {
        const d = await registry(env).discordRoles();
        const list = ADMIN_DISCORD.map((u) => ({ username: u, role: "creator", builtIn: true }))
          .concat(Object.entries(d).map(([id, r]) => ({ id, username: r.username, role: r.role, by: r.by, at: r.at })));
        return json(list);
      }
      if (path === "/api/admin/remove-right") {
        const id = String(body.id || "");
        if (!id) return json({ ok: true });
        if ((await registry(env).discordRole(id)) === "admin" && !isAdminProfile(env, profile)) return json({ error: "Only the creators can remove an admin." }, { status: 403 });
        await registry(env).setDiscordRole(id, null);
        return json({ ok: true });
      }
      if (path === "/api/admin/register-commands") {
        if (!isAdminProfile(env, profile)) return json({ error: "Only the creators can manage the bot." }, { status: 403 });
        const r = await registerCommands(env);
        return json(r, { status: r.ok ? 200 : 400 });
      }
      if (path === "/api/admin/delete-room") {
        const code = String(body.code || "").toLowerCase();
        if (!ROOM_RE.test(code)) return json({ error: "Bad room." }, { status: 400 });
        const r = (await registry(env).rooms())[code];
        if (r && r.type === "official" && !isAdminProfile(env, profile)) return json({ error: "Only the creators can delete official rooms." }, { status: 403 });
        await env.ROOMS.get(env.ROOMS.idFromName(code)).closeRoom("An admin");
        await registry(env).removeRoom(code);
        return json({ ok: true });
      }
      return json({ error: "Not found" }, { status: 404 });
    }

    if (path === "/api/logout" && request.method === "POST") {
      const secure = url.protocol === "https:" ? "; Secure" : "";
      return json({ ok: true }, { headers: { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}` } });
    }

    // ---- Sign in with Discord ----
    if (path === "/api/auth/discord") {
      if (!discordEnabled(env)) return new Response("Discord sign-in isn't set up yet.", { status: 404 });
      const state = crypto.randomUUID();
      const redirect = `${url.origin}/api/auth/discord/callback`;
      const to = `https://discord.com/oauth2/authorize?response_type=code&client_id=${env.DISCORD_CLIENT_ID}&scope=identify&prompt=none&state=${state}&redirect_uri=${encodeURIComponent(redirect)}`;
      const secure = url.protocol === "https:" ? "; Secure" : "";
      return new Response(null, { status: 302, headers: { Location: to, "Set-Cookie": `pov_oauth=${state}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure}` } });
    }
    if (path === "/api/auth/discord/callback") {
      if (!discordEnabled(env)) return new Response("Discord sign-in isn't set up yet.", { status: 404 });
      const state = url.searchParams.get("state");
      const cookieState = ((request.headers.get("Cookie") || "").match(/pov_oauth=([^;]+)/) || [])[1];
      const codeParam = url.searchParams.get("code");
      if (!codeParam || !state || state !== cookieState) return Response.redirect(`${url.origin}/me?tab=account&error=discord`, 302);
      const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: env.DISCORD_CLIENT_ID,
          client_secret: env.DISCORD_CLIENT_SECRET,
          grant_type: "authorization_code",
          code: codeParam,
          redirect_uri: `${url.origin}/api/auth/discord/callback`,
        }),
      });
      if (!tokenRes.ok) return Response.redirect(`${url.origin}/me?tab=account&error=discord`, 302);
      const { access_token } = await tokenRes.json();
      const meRes = await fetch("https://discord.com/api/users/@me", { headers: { Authorization: `Bearer ${access_token}` } });
      if (!meRes.ok) return Response.redirect(`${url.origin}/me?tab=account&error=discord`, 302);
      const d = await meRes.json();
      const uid = "d_" + d.id;
      const avatar = d.avatar ? `https://cdn.discordapp.com/avatars/${d.id}/${d.avatar}.png?size=128` : null;
      const discordName = (d.global_name || d.username || "Orphan").slice(0, 24);
      // Bring the guest's name, colour and rooms across the first time they sign in.
      const guestUid = await readSession(env, request);
      let carry = null;
      if (guestUid && guestUid !== uid && guestUid.startsWith("g_")) carry = await userStub(env, guestUid).exportData();
      await userStub(env, uid).linkDiscord({ id: d.id, username: d.username, avatar, name: discordName }, carry);
      const headers = new Headers({ Location: `${url.origin}/me?tab=account` });
      headers.append("Set-Cookie", await sessionCookie(env, url, uid));
      headers.append("Set-Cookie", "pov_oauth=; Path=/api/auth; Max-Age=0");
      return new Response(null, { status: 302, headers });
    }

    if (path.startsWith("/api/")) return new Response("Not found", { status: 404 });

    // Room links: give link previews (Discord, Messenger...) the room's name and full address.
    const rm = path.match(/^\/r\/([a-z0-9-]{3,32})\/?$/i);
    if (rm && request.method === "GET") {
      const code = rm[1].toLowerCase();
      const page = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      const name = await env.ROOMS.get(env.ROOMS.idFromName(code)).getName().catch(() => "");
      const title = name ? `${name} · Phils Orphanage` : `Room ${code} · Phils Orphanage`;
      const desc = "Join me to watch videos together, in sync.";
      const set = (v) => ({ element(el) { el.setAttribute("content", v); } });
      return new HTMLRewriter()
        .on("title", { element(el) { el.setInnerContent(title); } })
        .on('meta[property="og:title"]', set(title))
        .on('meta[property="og:description"]', set(desc))
        .on('meta[name="description"]', set(desc))
        .on('meta[property="og:image"]', set(`${url.origin}/logo.png`))
        .on("head", { element(el) { el.append(`<meta property="og:url" content="${url.origin}/r/${code}" />`, { html: true }); } })
        .transform(page);
    }
    return env.ASSETS.fetch(request);
  },
};

// ---------- one Durable Object per account ----------
export class User extends DurableObject {
  async getSecret() {
    let s = await this.ctx.storage.get("secret");
    if (!s) {
      s = b64url(crypto.getRandomValues(new Uint8Array(32)));
      await this.ctx.storage.put("secret", s);
    }
    return s;
  }
  async init(profile) {
    if (!(await this.ctx.storage.get("profile"))) await this.ctx.storage.put("profile", profile);
  }
  async getProfile() {
    let p = await this.ctx.storage.get("profile");
    if (!p) { p = { name: makeName(), color: pick(COLORS) }; await this.ctx.storage.put("profile", p); }
    return p;
  }
  async setProfile(patch) {
    const p = await this.getProfile();
    if (typeof patch.name === "string" && patch.name.trim()) p.name = patch.name.trim().slice(0, 24);
    if (typeof patch.color === "string" && /^#[0-9a-f]{6}$/i.test(patch.color)) p.color = patch.color.toLowerCase();
    await this.ctx.storage.put("profile", p);
    return p;
  }
  async visit(code) {
    const rooms = (await this.ctx.storage.get("rooms")) || {};
    rooms[code] = { code, name: rooms[code]?.name || "", lastVisited: Date.now(), firstVisited: rooms[code]?.firstVisited || Date.now() };
    const list = Object.values(rooms).sort((a, b) => b.lastVisited - a.lastVisited).slice(0, 50);
    await this.ctx.storage.put("rooms", Object.fromEntries(list.map((r) => [r.code, r])));
  }
  // Remember a room's name so the history still shows it after the room closes.
  async nameRoom(code, name) {
    const rooms = (await this.ctx.storage.get("rooms")) || {};
    if (!rooms[code] || !name || rooms[code].name === name) return;
    rooms[code].name = name;
    await this.ctx.storage.put("rooms", rooms);
  }
  async forget(code) {
    const rooms = (await this.ctx.storage.get("rooms")) || {};
    delete rooms[code];
    await this.ctx.storage.put("rooms", rooms);
  }
  async listRooms() {
    const rooms = (await this.ctx.storage.get("rooms")) || {};
    return Object.values(rooms).sort((a, b) => b.lastVisited - a.lastVisited);
  }
  // ---- login records live in their own object, keyed "login:<username>" ----
  async claimLogin(rec) {
    if (await this.ctx.storage.get("login")) return false;
    await this.ctx.storage.put("login", rec);
    return true;
  }
  async getLogin() { return (await this.ctx.storage.get("login")) || null; }
  async setPassword({ hash, salt }) {
    const rec = await this.ctx.storage.get("login");
    await this.ctx.storage.put("login", { ...rec, hash, salt });
  }
  async setLogin(username, useAsName) {
    const p = await this.getProfile();
    p.login = username;
    if (useAsName) p.name = username;
    await this.ctx.storage.put("profile", p);
  }
  async mergeRooms(incoming) {
    const rooms = (await this.ctx.storage.get("rooms")) || {};
    for (const [k, v] of Object.entries(incoming || {})) if (!rooms[k] || rooms[k].lastVisited < v.lastVisited) rooms[k] = v;
    await this.ctx.storage.put("rooms", rooms);
  }
  async exportData() {
    return { profile: await this.ctx.storage.get("profile"), rooms: (await this.ctx.storage.get("rooms")) || {} };
  }
  async linkDiscord(discord, carry) {
    let p = await this.ctx.storage.get("profile");
    if (!p) p = { name: discord.name, color: carry?.profile?.color || pick(COLORS) };
    p.discord = { id: discord.id, username: discord.username };
    p.avatar = discord.avatar;
    await this.ctx.storage.put("profile", p);
    if (carry?.rooms) {
      const rooms = (await this.ctx.storage.get("rooms")) || {};
      for (const [k, v] of Object.entries(carry.rooms)) if (!rooms[k] || rooms[k].lastVisited < v.lastVisited) rooms[k] = v;
      await this.ctx.storage.put("rooms", rooms);
    }
  }
}

// ---------- one Durable Object for the whole site: permanent rooms, room makers, known users ----------
export class Registry extends DurableObject {
  async rooms() { return (await this.ctx.storage.get("rooms")) || {}; }
  async addRoom(r) { const rooms = await this.rooms(); rooms[r.code] = r; await this.ctx.storage.put("rooms", rooms); }
  async removeRoom(code) {
    const rooms = await this.rooms(); delete rooms[code]; await this.ctx.storage.put("rooms", rooms);
    await this.ctx.storage.delete(["img:" + code + ":icon", "img:" + code + ":bg"]);
  }
  async setAccent(code, accent, glow) { const rooms = await this.rooms(); if (rooms[code]) { rooms[code].accent = accent; rooms[code].glow = glow; await this.ctx.storage.put("rooms", rooms); } }
  async renameRoom(code, name) { const rooms = await this.rooms(); if (rooms[code]) { rooms[code].name = name; await this.ctx.storage.put("rooms", rooms); } }
  async flag(k) { return !!(await this.ctx.storage.get("flag:" + k)); }
  async setFlag(k) { await this.ctx.storage.put("flag:" + k, true); }
  // Official room images (small: icons ~30 KB, backgrounds ~300 KB).
  async setImage(code, kind, data, type) {
    const v = Date.now();
    await this.ctx.storage.put("img:" + code + ":" + kind, { data, type, v });
    const rooms = await this.rooms();
    if (rooms[code]) { rooms[code][kind + "V"] = v; await this.ctx.storage.put("rooms", rooms); }
    return v;
  }
  async getImage(code, kind) { return (await this.ctx.storage.get("img:" + code + ":" + kind)) || null; }
  async deleteImage(code, kind) {
    await this.ctx.storage.delete("img:" + code + ":" + kind);
    const rooms = await this.rooms();
    if (rooms[code]) { delete rooms[code][kind + "V"]; await this.ctx.storage.put("rooms", rooms); }
  }
  async makers() { return (await this.ctx.storage.get("makers")) || {}; }
  async isMaker(uid) { return !!(await this.makers())[uid]; }
  async setMaker(uid, on) { const m = await this.makers(); if (on) m[uid] = true; else delete m[uid]; await this.ctx.storage.put("makers", m); }
  async users() { return (await this.ctx.storage.get("users")) || {}; }
  async discordRoles() { return (await this.ctx.storage.get("droles")) || {}; }
  async discordRole(id) { const d = await this.discordRoles(); return d[id] ? d[id].role : null; }
  async setDiscordRole(id, role, username, by) {
    const d = await this.discordRoles();
    if (role) d[id] = { role, username: username || (d[id] && d[id].username) || "", by: by || "", at: Date.now() };
    else delete d[id];
    await this.ctx.storage.put("droles", d);
  }
  async touchUser(uid, info) {
    const u = await this.users();
    const prev = u[uid];
    // Only write when something changed or it's been an hour, to keep writes low.
    if (prev && prev.name === info.name && prev.discord === info.discord && prev.discordId === info.discordId && Date.now() - prev.lastSeen < 3600000) return;
    u[uid] = { ...info, lastSeen: Date.now() };
    await this.ctx.storage.put("users", u);
  }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.state = (await this.ctx.storage.get("state")) || {
        videoId: null,
        title: null,
        playing: false,
        position: 0,
        updatedAt: Date.now(),
        rate: 1,
      };
      // The playlist is a library: videos stay after they play. index = the one playing now.
      this.queue = (await this.ctx.storage.get("queue")) || [];
      const idx = await this.ctx.storage.get("index");
      if (idx === undefined) {
        const st = (await this.ctx.storage.get("state")) || {};
        const cur = st.videoId || st.url || st.ref;
        if (cur) { this.queue.unshift({ kind: st.kind || "youtube", videoId: st.videoId || null, url: st.url || null, ref: st.ref || null, title: st.title, addedBy: "" }); this.index = 0; }
        else this.index = -1;
      } else this.index = idx;
      // Repair: the video on screen must always be in the playlist (older rooms could lose it).
      {
        const st = this.state, key = st.videoId || st.url || st.ref;
        if (key) {
          const at = this.queue.findIndex((q) => (q.videoId || q.url || q.ref) === key);
          if (at >= 0) this.index = at;
          else { this.queue.unshift({ kind: st.kind || "youtube", videoId: st.videoId || null, url: st.url || null, ref: st.ref || null, title: st.title, addedBy: "" }); this.index = 0; }
        }
      }
      // Stand-in controller when no warden/mod is online. Saved, so it survives the room going to sleep.
      this.tempId = (await this.ctx.storage.get("tempId")) || null;
      // Screen sharing: { cid, uid, name } of the connection sharing right now, or null.
      this.screen = (await this.ctx.storage.get("screen")) || null;
      this.chat = (await this.ctx.storage.get("chat")) || [];
      this.hostId = (await this.ctx.storage.get("hostId")) || null;
      this.settings = (await this.ctx.storage.get("settings")) || { hostOnly: false };
      this.ownerId = (await this.ctx.storage.get("ownerId")) || null; // whoever opened the room first
      this.mods = (await this.ctx.storage.get("mods")) || [];
      this.bans = (await this.ctx.storage.get("bans")) || {};
      this.roomName = (await this.ctx.storage.get("roomName")) || "";
      this.closed = false;
      this.type = (await this.ctx.storage.get("type")) || "temp"; // temp | saved | official
      this.code = (await this.ctx.storage.get("code")) || null;
      this.theme = (await this.ctx.storage.get("theme")) || "";
      this.accent = (await this.ctx.storage.get("accent")) || "";
      this.iconV = (await this.ctx.storage.get("iconV")) || 0;
      this.bgV = (await this.ctx.storage.get("bgV")) || 0;
      const g = await this.ctx.storage.get("glow");
      this.glow = typeof g === "number" ? g : 30; // neon brightness, 5-100%
    });
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    let who = {};
    try { who = JSON.parse(decodeURIComponent(request.headers.get("X-User") || "")); } catch {}
    server.serializeAttachment({ id: null, uid: who.id, name: who.name, color: who.color, avatar: who.avatar || null, admin: !!who.admin, maker: !!who.maker, creator: !!who.creator, joinedAt: Date.now() });
    const code = request.headers.get("X-Room");
    if (code && code !== this.code) { this.code = code; await this.ctx.storage.put("code", code); }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- helpers ----------
  send(ws, msg) {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }
  broadcast(msg, except) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const a = ws.deserializeAttachment();
      if (!a || !a.id) continue; // not joined yet
      try { ws.send(data); } catch {}
    }
  }
  users() {
    const seen = new Map();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.id && !a.kicked && !seen.has(a.id)) seen.set(a.id, { id: a.id, name: a.name, color: a.color, avatar: a.avatar, joinedAt: a.joinedAt, role: this.roleOf(a.id) });
    }
    return [...seen.values()].sort((x, y) => x.joinedAt - y.joinedAt);
  }
  // Called by the Worker (RPC) to show room names in "My Rooms".
  async getName() {
    return this.closed ? "" : this.roomName;
  }
  async setImageVersion(kind, v) {
    if (kind === "icon") this.iconV = v; else this.bgV = v;
    await this.ctx.storage.put(kind + "V", v);
    this.broadcast(this.snapshot());
  }
  async getInfo() {
    const playing = !!this.mediaKey() && this.state.playing;
    return { alive: this.type !== "temp" || !!this.hostId, name: this.roomName, type: this.type, theme: this.theme, accent: this.accent, glow: this.glow, playing, title: this.state.title, viewers: this.users().length };
  }
  // Set up a permanent room (called by the Worker when a room maker creates one).
  async init({ code, type, name, theme, accent, hostId }) {
    this.code = code; this.type = type; this.roomName = name; this.theme = theme || ""; this.accent = accent || ""; this.hostId = hostId; this.ownerId = hostId;
    await this.ctx.storage.put({ code, type, roomName: name, theme: this.theme, accent: this.accent, hostId, ownerId: hostId });
  }
  // Admin delete, or the warden pressing Close room.
  async closeRoom(byName, reason = "closed") {
    const ids = new Set(this.users().map((u) => u.id));
    for (const id of ids) this.boot(id, { type: "closed", by: byName, reason });
    const wasPermanent = this.type !== "temp";
    const code = this.code;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // Start fresh: if anyone opens this link again it's a brand-new everyday room.
    this.state = { kind: "youtube", videoId: null, url: null, ref: null, title: null, playing: false, position: 0, updatedAt: Date.now(), rate: 1 };
    this.queue = []; this.index = -1; this.chat = []; this.mods = []; this.bans = {}; this.roomName = "";
    this.hostId = null; this.ownerId = null; this.tempId = null; this.screen = null; this.settings = {}; this.type = "temp"; this.theme = ""; this.accent = ""; this.code = null; this.iconV = 0; this.bgV = 0;
    if (wasPermanent && code) await this.env.REGISTRY.get(this.env.REGISTRY.idFromName("main")).removeRoom(code).catch(() => {});
  }
  // Everyday rooms: stay open while the warden or any mod is here; 5 minutes after the last one leaves, they close.
  staffOnline() {
    return this.users().some((u) => this.isStaff(u.id));
  }
  async checkTempRoom() {
    if (this.type !== "temp" || !this.hostId) return;
    const pending = await this.ctx.storage.getAlarm();
    if (this.staffOnline()) {
      if (pending) { await this.ctx.storage.deleteAlarm(); this.system("A warden or mod is back, so the room stays open."); }
    } else if (!pending) {
      await this.ctx.storage.setAlarm(Date.now() + (Number(this.env.TEMP_CLOSE_SECONDS) || 300) * 1000);
      if (this.users().length) this.system("The warden and mods have left. This room closes in 5 minutes unless one of them comes back.");
    }
  }
  async alarm() {
    if (this.type === "temp" && !this.staffOnline()) await this.closeRoom(null, "expired");
  }
  roleOf(id) {
    if (id === this.hostId) return "warden";
    if (this.isAdminHere(id)) return "admin";
    if (this.mods.includes(id)) return "mod";
    if (id === this.tempId) return "temp";
    return null;
  }
  isAdminHere(id) {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.id === id && a.admin && !a.kicked) return true;
    }
    return false;
  }
  // Can this person change the room itself (name, colours, images, delete)?
  // Official rooms: creators only. Other rooms: the warden or an admin.
  canManage(a) {
    return this.type === "official" ? !!a.creator : this.isTop(a.id);
  }
  // The warden, or a site admin (admins are wardens everywhere).
  isTop(id) {
    return id === this.hostId || this.isAdminHere(id);
  }
  isStaff(id) {
    return this.isTop(id) || this.mods.includes(id);
  }
  // Everyone gets the user list; staff also get the ban list.
  pushUsers() {
    const users = this.users();
    const bans = Object.entries(this.bans).map(([id, b]) => ({ id, ...b }));
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a || !a.id || a.kicked) continue;
      this.send(ws, { type: "users", users, hostId: this.hostId, ownerId: this.ownerId, ...(this.isStaff(a.id) ? { bans } : {}) });
    }
  }
  // Remove someone's connections (all their tabs).
  boot(id, notice) {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a || a.id !== id) continue;
      ws.serializeAttachment({ ...a, kicked: true });
      this.send(ws, notice);
      try { ws.close(4000, notice.type); } catch {}
    }
  }
  socketByCid(cid) {
    if (!cid) return null;
    for (const s of this.ctx.getWebSockets()) {
      const b = s.deserializeAttachment();
      if (b && b.cid === cid && !b.kicked) return s;
    }
    return null;
  }
  async stopScreen(note) {
    if (!this.screen) return;
    this.screen = null;
    await this.ctx.storage.put("screen", null);
    this.broadcast(this.snapshot());
    if (note) this.system(note);
  }
  snapshot() {
    return {
      type: "state",
      state: this.state,
      queue: this.queue,
      index: this.index,
      hostId: this.hostId,
      settings: this.settings,
      roomName: this.roomName,
      roomType: this.type,
      makersCanAdd: this.makersCanAdd(),
      theme: this.theme,
      accent: this.accent,
      glow: this.glow,
      icon: this.iconV && this.code ? `/api/img/${this.code}/icon?v=${this.iconV}` : (this.type === "official" && ROOM_ART[this.code] ? ROOM_ART[this.code].icon : null),
      bg: this.bgV && this.code ? `/api/img/${this.code}/bg?v=${this.bgV}` : (this.type === "official" && ROOM_ART[this.code] ? ROOM_ART[this.code].bg : null),
      serverTime: Date.now(),
      debug: this.debugOn(),
      screen: this.screen ? { cid: this.screen.cid, uid: this.screen.uid, name: this.screen.name } : null,
    };
  }
  // Drop anyone whose device stopped checking in (closed tab, phone switched app or lost signal)
  // so "who's in charge" and the room-closing timer react within about half a minute, not minutes.
  async sweepStale(except) {
    const now = Date.now();
    for (const s of this.ctx.getWebSockets()) {
      if (s === except) continue;
      const b = s.deserializeAttachment();
      if (b && b.id && !b.kicked && b.seen && now - b.seen > 30000) await this.left(s);
    }
  }
  // Playback debug log (turned on by anyone opening the room with ?debug=1, lasts an hour).
  debugOn() { return !!this.dbgAt && Date.now() - this.dbgAt < 24 * 3600e3; } // lasts 24h from the last ?debug=1
  async getDebug() {
    const log = this.dbgLog || (await this.ctx.storage.get("dbgLog")) || [];
    return log.join("\n");
  }
  currentPosition() {
    const s = this.state;
    return s.playing ? s.position + ((Date.now() - s.updatedAt) / 1000) * s.rate : s.position;
  }
  async save(...keys) {
    const obj = {};
    for (const k of keys) obj[k] = k === "hostId" ? this.hostId : this[k];
    await this.ctx.storage.put(obj);
  }
  // The warden seat is permanent: it's only filled automatically for a brand-new room.
  async ensureHost() {
    const list = this.users();
    if (!list.length || this.hostId || this.type === "official") return;
    this.hostId = list[0].id;
    this.ownerId = this.ownerId || list[0].id;
    await this.ctx.storage.put({ hostId: this.hostId, ownerId: this.ownerId });
    this.system(`${list[0].name} opened the room and is its warden.`);
  }
  system(text) {
    const msg = { type: "chat", system: true, text, t: Date.now() };
    this.chat.push(msg);
    if (this.chat.length > CHAT_HISTORY) this.chat.splice(0, this.chat.length - CHAT_HISTORY);
    this.ctx.storage.put("chat", this.chat);
    this.broadcast(msg);
  }
  canControl(a) {
    // Warden and mods always; everyone else only if the warden opened up playback.
    return !!this.settings.openPlayback || this.isStaff(a.id) || a.id === this.tempId;
  }
  // Adding/removing playlist videos: warden and mods, or everyone in an open room.
  canEdit(a) {
    if (this.type === "official") return this.isAdminHere(a.id); // only site admins curate official rooms
    return !!this.settings.openPlayback || this.isStaff(a.id);
  }
  // Rooms where approved room makers can add videos too (and remove their own).
  makersCanAdd() {
    return this.type === "official" && this.code === "entertainment";
  }
  canAdd(a) {
    return this.canEdit(a) || (this.makersCanAdd() && !!a.maker);
  }
  // If no warden or mod is online, the person who's been here longest is the stand-in.
  updateTemp() {
    const list = this.users();
    const staffOn = list.some((u) => this.isStaff(u.id));
    let next = null;
    if (!staffOn && list.length) next = list.some((u) => u.id === this.tempId) ? this.tempId : list[0].id;
    if (next !== this.tempId) {
      this.tempId = next;
      this.ctx.storage.put("tempId", next);
      const who = list.find((u) => u.id === next);
      if (who) this.system(`No warden or mods online, so ${who.name} is in charge of playback for now.`);
      return true;
    }
    return false;
  }
  mediaKey() {
    const st = this.state;
    if (!st.kind || st.kind === "youtube") return st.videoId || null;
    if (st.kind === "file") return st.url || null;
    return st.ref ? `${st.kind}:${st.ref}` : null;
  }
  async oembedTitle(endpoint) {
    const info = await this.oembed(endpoint);
    return info ? info.title : null;
  }
  // Title and preview picture (just its web address - nothing is copied or stored but the link).
  async oembed(endpoint) {
    try {
      const r = await fetch(endpoint, { headers: { "User-Agent": "Mozilla/5.0 PhilsOrphanageVideoSync" } });
      if (!r.ok) return null;
      const j = await r.json();
      const title = typeof j.title === "string" ? j.title.slice(0, 200) : null;
      const thumb = typeof j.thumbnail_url === "string" && /^https:\/\//.test(j.thumbnail_url) ? j.thumbnail_url.slice(0, 500) : null;
      return { title, thumb };
    } catch { return null; }
  }
  // Older SoundCloud/Vimeo playlist items were saved without a picture: look them up once.
  async backfillThumbs() {
    if (this.thumbsChecked) return;
    this.thumbsChecked = true;
    let changed = false;
    for (const q of this.queue) {
      // Tidy the names of direct links added before "Direct link: website" existed.
      if (q.kind === "file" && !q.named && q.url) {
        q.named = true;
        try { const t = directTitle(new URL(q.url)); if (t !== q.title) { q.title = t; changed = true; } } catch {}
      }
    }
    if (this.state.kind === "file" && this.state.url) {
      const cur = this.queue.find((q) => q.url === this.state.url);
      if (cur && cur.title !== this.state.title) { this.state.title = cur.title; await this.save("state"); changed = true; }
    }
    for (const q of this.queue.slice(0, 40)) {
      if (q.thumb || q.thumbTried || (q.kind !== "vimeo" && q.kind !== "soundcloud")) continue;
      q.thumbTried = true;
      const ep = q.kind === "vimeo" ? `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(q.ref)}` : `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(q.ref)}`;
      const info = await this.oembed(ep);
      if (info && info.thumb) { q.thumb = info.thumb; changed = true; }
    }
    await this.save("queue");
    if (changed) this.broadcast(this.snapshot());
  }
  async setVideo(item) {
    this.state = {
      kind: item.kind || "youtube",
      videoId: item.videoId || null,
      url: item.url || null,
      ref: item.ref || null,
      title: item.title || null,
      finished: false,
      playing: true,
      position: 0,
      updatedAt: Date.now(),
      rate: 1,
    };
    await this.save("state");
  }
  async lookupTitle(videoId) {
    try {
      const r = await fetch(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + videoId)}`
      );
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j.title === "string" ? j.title.slice(0, 200) : null;
    } catch {
      return null;
    }
  }

  // ---------- WebSocket events (hibernation API) ----------
  async webSocketMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== "string") return;
    const a = ws.deserializeAttachment() || {};

    // The debug switch must survive the room going to sleep between messages.
    if (this.dbgAt === undefined) this.dbgAt = (await this.ctx.storage.get("dbgAt")) || 0;
    if (msg.type === "ping") {
      const now = Date.now();
      if (a.id) ws.serializeAttachment({ ...a, seen: now });
      this.send(ws, { type: "pong", t: msg.t, serverTime: now });
      await this.sweepStale(ws);
      return;
    }
    if (msg.type === "leave") return this.left(ws);

    if (msg.type === "hello") {
      if (!a.uid) return;
      this.backfillThumbs().catch(() => {});
      // Clear out anyone who silently vanished before working out who's here and where playback is.
      await this.sweepStale(ws);
      if (this.closed) {
        ws.serializeAttachment({ ...a, kicked: true });
        this.send(ws, { type: "closed" });
        try { ws.close(4002, "closed"); } catch {}
        return;
      }
      if (this.bans[a.uid]) {
        ws.serializeAttachment({ ...a, kicked: true });
        this.send(ws, { type: "banned" });
        try { ws.close(4001, "banned"); } catch {}
        return;
      }
      const id = a.uid, name = a.name || "Orphan", color = a.color || "#c9b37e";
      const wasPresent = this.users().some((u) => u.id === id);
      const cid = a.cid || crypto.randomUUID().slice(0, 12);
      ws.serializeAttachment({ ...a, id, cid, seen: Date.now() });
      this.send(ws, { type: "welcome", you: id, cid, chat: this.chat });
      // The person sharing their screen reloaded or reconnected: that share is gone.
      if (this.screen && this.screen.uid === id && !this.socketByCid(this.screen.cid)) await this.stopScreen(null);
      if (!wasPresent) this.system(`${name} wandered in.`);
      await this.ensureHost();
      await this.checkTempRoom();
      const changed = this.updateTemp();
      if (changed) this.broadcast(this.snapshot()); else this.send(ws, this.snapshot());
      this.pushUsers();
      return;
    }

    if (!a.id) return; // must say hello first

    switch (msg.type) {
      case "debug_on": {
        const was = this.debugOn();
        this.dbgAt = Date.now();
        await this.ctx.storage.put("dbgAt", this.dbgAt);
        if (!was) {
          // Keep what was already logged; just mark where the new session starts.
          if (!this.dbgLog) this.dbgLog = (await this.ctx.storage.get("dbgLog")) || [];
          this.dbgLog.push(`----- logging on (${new Date().toISOString()}) by ${a.name} -----`);
          await this.ctx.storage.put("dbgLog", this.dbgLog);
          this.broadcast(this.snapshot());
        }
        return;
      }
      case "dbg": {
        if (!this.debugOn() || !Array.isArray(msg.lines)) return;
        if (!this.dbgLog) this.dbgLog = (await this.ctx.storage.get("dbgLog")) || [];
        const now = new Date();
        for (const l of msg.lines.slice(0, 60)) this.dbgLog.push(`${String(l).slice(0, 200)}  [${a.name}]`);
        if (this.dbgLog.length > 600) this.dbgLog.splice(0, this.dbgLog.length - 600);
        await this.ctx.storage.put("dbgLog", this.dbgLog);
        return;
      }
      case "chat": {
        const text = String(msg.text || "").trim().slice(0, 500);
        if (!text) return;
        const out = { type: "chat", from: a.name, color: a.color, id: a.id, text, t: Date.now() };
        this.chat.push(out);
        if (this.chat.length > CHAT_HISTORY) this.chat.splice(0, this.chat.length - CHAT_HISTORY);
        await this.save("chat");
        this.broadcast(out);
        return;
      }

      case "play":
      case "pause":
      case "seek": {
        if (!this.canControl(a)) return this.send(ws, this.snapshot());
        if (!this.mediaKey()) return;
        if (msg.type === "play" && this.screen) { this.send(ws, { type: "error", text: "Someone's sharing their screen. Stop the share to go back to the playlist." }); return this.send(ws, this.snapshot()); }
        const pos = Number.isFinite(msg.position) ? Math.max(0, msg.position) : this.currentPosition();
        if (msg.type === "play") this.state.playing = true;
        if (msg.type === "pause") this.state.playing = false;
        this.state.finished = false;
        this.state.position = pos;
        this.state.updatedAt = Date.now();
        await this.save("state");
        this.broadcast({ ...this.snapshot(), by: a.name, action: msg.type });
        return;
      }

      case "screen_start": {
        // Share screen: staff only (warden, mods, admins, or the stand-in when no staff are here).
        if (!this.canControl(a)) return this.send(ws, { type: "error", text: "Only the warden and mods can share their screen." });
        if (this.screen && this.screen.cid !== a.cid && this.socketByCid(this.screen.cid)) return this.send(ws, { type: "error", text: `${this.screen.name} is already sharing their screen.` });
        this.screen = { cid: a.cid, uid: a.id, name: a.name };
        await this.ctx.storage.put("screen", this.screen);
        // Pause the playlist while someone shares.
        if (this.state.playing) { this.state.position = this.currentPosition(); this.state.playing = false; this.state.updatedAt = Date.now(); await this.save("state"); }
        this.broadcast(this.snapshot());
        this.system(`${a.name} is sharing their screen.`);
        return;
      }
      case "screen_stop": {
        if (!this.screen) return;
        if (this.screen.cid !== a.cid && !this.canControl(a)) return;
        await this.stopScreen(this.screen.cid === a.cid ? `${a.name} stopped sharing their screen.` : `${a.name} stopped ${this.screen.name}'s screen share.`);
        return;
      }
      case "rtc": {
        // Pass WebRTC set-up messages (offer / answer / connection details) between two connections in this room.
        const to = this.socketByCid(String(msg.to || ""));
        if (!to || msg.data === undefined) return;
        const raw = JSON.stringify(msg.data);
        if (raw.length > 60000) return;
        this.send(to, { type: "rtc", from: a.cid, data: msg.data });
        return;
      }

      case "rate": {
        // Playback speed (0.25x - 2x), shared by everyone. Resets to normal when the video changes.
        if (!this.canControl(a)) return this.send(ws, this.snapshot());
        if (!this.mediaKey()) return;
        const rate = Math.min(2, Math.max(0.25, Number(msg.rate) || 1));
        this.state.position = Number.isFinite(msg.position) ? Math.max(0, msg.position) : this.currentPosition();
        this.state.rate = rate;
        this.state.updatedAt = Date.now();
        await this.save("state");
        this.broadcast({ ...this.snapshot(), by: a.name, action: "speed" });
        // Also logged in the chat so there's a record of it.
        this.system(rate === 1 ? `${a.name} set the speed back to normal.` : `${a.name} set the speed to ${rate}×.`);
        return;
      }

      case "load": // play now
      case "queue_add": {
        if (!this.canAdd(a)) return this.send(ws, { type: "error", text: "Only the warden and mods can add videos." });
        // "Play now" interrupts everyone, so in shared rooms only full editors can use it.
        if (msg.type === "load" && !this.canEdit(a) && this.mediaKey() && this.state.playing) msg.type = "queue_add";
        if (this.queue.length >= MAX_QUEUE) return this.send(ws, { type: "error", text: "The playlist is full. Remove some videos first." });
        let item;
        const kind = msg.kind || (msg.url ? "file" : "youtube");
        if (kind === "vimeo") {
          const ref = String(msg.ref || "");
          if (!/^https:\/\/vimeo\.com\/\d+(\/[0-9a-f]+)?$/.test(ref)) return this.send(ws, { type: "error", text: "That Vimeo link doesn't look right." });
          const info = await this.oembed(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(ref)}`);
          item = { kind, ref, title: (info && info.title) || "Vimeo video", thumb: info && info.thumb, addedBy: a.name, addedById: a.id };
        } else if (kind === "soundcloud") {
          const ref = String(msg.ref || "");
          if (!/^https:\/\/soundcloud\.com\/[^\s?#]+$/.test(ref) || ref.length > 500) return this.send(ws, { type: "error", text: "That SoundCloud link doesn't look right." });
          const info = await this.oembed(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(ref)}`);
          item = { kind, ref, title: (info && info.title) || "SoundCloud track", thumb: info && info.thumb, addedBy: a.name, addedById: a.id };
        } else if (kind === "twitch") {
          const ref = String(msg.ref || "");
          const m = ref.match(/^(channel:[a-z0-9_]{3,25}|video:\d{1,15})$/);
          if (!m) return this.send(ws, { type: "error", text: "That Twitch link doesn't look right." });
          const [t, v] = ref.split(":");
          item = { kind, ref, title: t === "channel" ? `${v} on Twitch (live)` : `Twitch video ${v}`, addedBy: a.name, addedById: a.id };
        } else if (kind === "x") {
          // X (Twitter) post: play the video file behind it, so it syncs like a direct link.
          const id = String(msg.ref || "");
          if (!/^\d{5,25}$/.test(id)) return this.send(ws, { type: "error", text: "That X link doesn't look right." });
          const n = Math.max(0, Math.min(3, (msg.n | 0) - 1));
          const v = await resolveXVideo(id, n);
          if (v.error) return this.send(ws, { type: "error", text: v.error });
          item = { kind: "file", url: v.url, title: v.title, thumb: v.thumb || undefined, source: "x", xRef: id, named: true, addedBy: a.name, addedById: a.id };
        } else if (msg.url) {
          // Direct link to a media file (mp4, mp3, webm...): everyone's browser plays it itself.
          const url = String(msg.url).trim();
          let u;
          try { u = new URL(url); } catch {}
          if (!u || !/^https?:$/.test(u.protocol) || url.length > 2048) return this.send(ws, { type: "error", text: "That link doesn't look right." });
          item = { kind: "file", url, title: directTitle(u), addedBy: a.name, addedById: a.id };
        } else {
          const videoId = String(msg.videoId || "");
          if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return this.send(ws, { type: "error", text: "That isn't a YouTube video." });
          const title = (await this.lookupTitle(videoId)) || videoId;
          item = { kind: "youtube", videoId, title, addedBy: a.name, addedById: a.id };
        }
        const title = item.title;
        this.queue.push(item);
        if (msg.type === "load" || !this.mediaKey() || this.state.finished) {
          this.index = this.queue.length - 1;
          await this.setVideo(item);
          this.system(`${a.name} put on “${title}”.`);
        } else {
          this.system(`${a.name} added “${title}” to the playlist.`);
        }
        await this.save("queue", "index");
        this.broadcast(this.snapshot());
        return;
      }

      case "queue_remove": {
        const i = msg.index | 0;
        if (i < 0 || i >= this.queue.length) return;
        const own = this.makersCanAdd() && a.maker && this.queue[i].addedById === a.id;
        if (!this.canEdit(a) && !own) return;
        const removed = this.queue[i];
        const wasCurrent = i === this.index && !!this.mediaKey() && (removed.videoId || removed.url || removed.ref) === (this.state.videoId || this.state.url || this.state.ref);
        this.queue.splice(i, 1);
        if (wasCurrent) {
          // Removing the video that's on: move on to the next one, or clear the player if it was the last.
          if (i < this.queue.length) {
            this.index = i;
            const wasPlaying = this.state.playing;
            await this.setVideo(this.queue[i]);
            if (!wasPlaying) { this.state.playing = false; await this.save("state"); }
          } else {
            this.index = -1;
            this.state = { kind: "youtube", videoId: null, url: null, ref: null, title: null, playing: false, position: 0, updatedAt: Date.now(), rate: 1 };
            await this.save("state");
          }
        } else if (i <= this.index) this.index -= 1;
        await this.save("queue", "index");
        this.broadcast(this.snapshot());
        return;
      }

      case "set_accent": {
        if (this.type === "temp" || !this.canManage(a)) return;
        if ("accent" in msg) {
          if (msg.accent && !/^#[0-9a-f]{6}$/i.test(msg.accent)) return;
          this.accent = (msg.accent || "").toLowerCase(); // "" = neon off
        }
        if ("glow" in msg) this.glow = Math.max(5, Math.min(100, Math.round(Number(msg.glow) || 30)));
        await this.ctx.storage.put({ accent: this.accent, glow: this.glow });
        if (this.code) await this.env.REGISTRY.get(this.env.REGISTRY.idFromName("main")).setAccent(this.code, this.accent, this.glow).catch(() => {});
        this.broadcast(this.snapshot());
        return;
      }

      case "loop": {
        if (!this.canControl(a)) return;
        if ("video" in msg) {
          this.settings.loopVideo = !!msg.video;
          this.system(this.settings.loopVideo ? `${a.name} turned on Loop video.` : `${a.name} turned off Loop video.`);
        }
        if ("playlist" in msg) {
          this.settings.loopPlaylist = !!msg.playlist;
          this.system(this.settings.loopPlaylist ? `${a.name} turned on Loop playlist.` : `${a.name} turned off Loop playlist.`);
        }
        await this.save("settings");
        this.broadcast(this.snapshot());
        return;
      }

      case "queue_move": {
        // Drag-and-drop reordering (warden and mods).
        if (!this.canEdit(a)) return;
        const from = msg.from | 0, to = msg.to | 0;
        const n = this.queue.length;
        if (from < 0 || from >= n || to < 0 || to >= n || from === to) return;
        const [item] = this.queue.splice(from, 1);
        this.queue.splice(to, 0, item);
        // Keep the "now playing" marker on the same video.
        if (this.index === from) this.index = to;
        else if (from < this.index && to >= this.index) this.index -= 1;
        else if (from > this.index && to <= this.index) this.index += 1;
        await this.save("queue", "index");
        this.broadcast(this.snapshot());
        return;
      }

      case "queue_play": {
        if (!this.canControl(a)) return;
        const i = msg.index | 0;
        if (i < 0 || i >= this.queue.length) return;
        const item = this.queue[i];
        this.index = i;
        await this.setVideo(item);
        await this.save("index");
        this.system(`${a.name} put on “${item.title}”.`);
        this.broadcast(this.snapshot());
        return;
      }

      case "next":
      case "ended": {
        // "ended" comes from every client when a video finishes; only act once per video.
        if (msg.type === "next" && !this.canControl(a)) return;
        if (msg.type === "ended" && (msg.key || msg.videoId) !== this.mediaKey()) return;
        if (msg.type === "ended" && !this.state.playing) return;
        // Ignore late "ended" reports right after a video (re)started.
        if (msg.type === "ended" && this.currentPosition() < 3) return;
        if (msg.type === "ended" && this.settings.loopVideo) {
          this.state.position = 0;
          this.state.playing = true;
          this.state.updatedAt = Date.now();
          await this.save("state");
          this.broadcast(this.snapshot());
          return;
        }
        let nextIndex = this.index + 1;
        if (nextIndex >= this.queue.length && this.settings.loopPlaylist && this.queue.length) nextIndex = 0;
        // Pressing Skip on the last item goes round to the first (with only one item it just finishes it).
        if (msg.type === "next" && nextIndex >= this.queue.length && this.queue.length > 1) nextIndex = 0;
        const item = this.queue[nextIndex];
        if (item) {
          this.index = nextIndex;
          await this.setVideo(item);
          await this.save("index");
        } else {
          this.state.finished = true;
          this.state.playing = false;
          // Stop exactly where the video ended (the player's own end time), not wherever the server clock got to.
          this.state.position = Number.isFinite(msg.position) && msg.position > 0 ? Math.min(msg.position, 86400) : this.currentPosition();
          this.state.updatedAt = Date.now();
          await this.save("state");
        }
        this.broadcast(this.snapshot());
        return;
      }

      case "profile": {
        const name = String(msg.name || "").trim().slice(0, 24) || a.name;
        const color = /^#[0-9a-f]{6}$/i.test(msg.color || "") ? msg.color : a.color;
        for (const s of this.ctx.getWebSockets()) {
          const sa = s.deserializeAttachment();
          if (sa && sa.id === a.id) s.serializeAttachment({ ...sa, name, color });
        }
        if (name !== a.name) this.system(`${a.name} is now known as ${name}.`);
        this.pushUsers();
        return;
      }

      case "settings": {
        if (!this.isTop(a.id)) return;
        if ("openPlayback" in msg) {
          this.settings.openPlayback = !!msg.openPlayback;
          this.system(this.settings.openPlayback ? "Everyone can control playback now." : "Only the warden and mods can control playback now.");
        }
        if ("anyoneShares" in msg) {
          this.settings.anyoneShares = !!msg.anyoneShares;
          this.system(this.settings.anyoneShares ? "Everyone can share this room now." : "Only the warden and mods can share this room now.");
        }
        await this.save("settings");
        this.broadcast(this.snapshot());
        return;
      }

      case "mod": {
        // Only the warden can add or remove moderators.
        if (!this.isTop(a.id)) return;
        const target = this.users().find((u) => u.id === msg.id);
        if (!target || target.id === this.hostId) return;
        const has = this.mods.includes(target.id);
        if (msg.on && !has) this.mods.push(target.id);
        if (!msg.on && has) this.mods = this.mods.filter((x) => x !== target.id);
        await this.save("mods");
        this.system(msg.on ? `${a.name} made ${target.name} a moderator.` : `${a.name} removed ${target.name} as moderator.`);
        this.updateTemp();
        this.pushUsers();
        this.broadcast(this.snapshot());
        return;
      }

      case "kick":
      case "ban": {
        if (!this.isStaff(a.id)) return;
        const targetId = String(msg.id || "");
        if (!targetId || targetId === a.id || targetId === this.hostId) return;
        // Moderators can't remove other moderators; only the warden can.
        const actorIsTop = this.isTop(a.id);
        if (this.isAdminHere(targetId)) return this.send(ws, { type: "error", text: "Admins can't be removed." });
        if (this.mods.includes(targetId) && !actorIsTop) return this.send(ws, { type: "error", text: "Only the warden can remove a moderator." });
        const target = this.users().find((u) => u.id === targetId);
        const targetName = target ? target.name : (msg.name || "Someone");
        if (msg.type === "ban") {
          this.bans[targetId] = { name: targetName, by: a.name, t: Date.now() };
          this.mods = this.mods.filter((x) => x !== targetId);
          await this.save("bans", "mods");
          this.boot(targetId, { type: "banned", by: a.name });
          this.system(`${a.name} banned ${targetName}.`);
        } else {
          if (!target) return;
          this.boot(targetId, { type: "kicked", by: a.name });
          this.system(`${a.name} removed ${targetName} from the room.`);
        }
        this.pushUsers();
        return;
      }

      case "rename_room": {
        if (!this.canManage(a)) return;
        const name = String(msg.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
        if (name === this.roomName) return;
        this.roomName = name;
        await this.ctx.storage.put("roomName", name);
        this.system(name ? `${a.name} named the room “${name}”.` : `${a.name} cleared the room name.`);
        if (this.type !== "temp" && this.code && name) await this.env.REGISTRY.get(this.env.REGISTRY.idFromName("main")).renameRoom(this.code, name).catch(() => {});
        this.broadcast(this.snapshot());
        return;
      }

      case "unban": {
        if (!this.isStaff(a.id)) return;
        const b = this.bans[msg.id];
        if (!b) return;
        delete this.bans[msg.id];
        await this.save("bans");
        this.system(`${a.name} unbanned ${b.name}.`);
        this.pushUsers();
        return;
      }

      case "make_host": {
        if (!this.isTop(a.id)) return;
        const target = this.users().find((u) => u.id === msg.id);
        if (!target || target.id === a.id) return;
        // The old warden stays on as a moderator.
        this.mods = this.mods.filter((x) => x !== target.id);
        if (!this.mods.includes(a.id)) this.mods.push(a.id);
        this.hostId = target.id;
        await this.save("hostId", "mods");
        this.system(`${a.name} handed the warden role to ${target.name}.`);
        this.updateTemp();
        this.pushUsers();
        this.broadcast(this.snapshot());
        return;
      }

      case "close_room": {
        // Warden (or a site admin; creators for official rooms): remove everyone and wipe the room.
        if (!this.canManage(a)) return;
        await this.closeRoom(a.name);
        return;
      }
    }
  }

  async webSocketClose(ws) {
    await this.left(ws);
  }
  async webSocketError(ws) {
    await this.left(ws);
  }
  async left(ws) {
    const a = ws.deserializeAttachment();
    try { ws.close(1000, "bye"); } catch {}
    if (!a || !a.id || a.kicked) return;
    if (this.screen && this.screen.cid === a.cid) {
      ws.serializeAttachment({ ...a, kicked: true });
      await this.stopScreen(`${a.name}'s screen share ended.`);
      ws.serializeAttachment(a);
    }
    // Is this person still connected in another tab?
    const still = this.ctx.getWebSockets().some((s) => s !== ws && s.deserializeAttachment()?.id === a.id);
    if (still) return;
    ws.serializeAttachment({ ...a, kicked: true }); // drop them from the list right away
    const others = this.users().filter((u) => u.id !== a.id);
    if (!others.length) {
      this.tempId = null;
      this.ctx.storage.put("tempId", null);
      // Room is empty: pause so it doesn't "keep playing" while nobody is here.
      if (this.state.playing) {
        // Freeze where it was when the last person was last seen, not when we noticed they'd gone.
        const until = a.seen ? Math.min(Date.now(), a.seen + 10000) : Date.now();
        const st = this.state;
        st.position = Math.max(0, st.position + ((until - st.updatedAt) / 1000) * (st.rate || 1));
        st.playing = false;
        st.updatedAt = Date.now();
        await this.save("state");
      }
      await this.checkTempRoom(); // empty everyday room: start its 5-minute countdown
      return;
    }
    this.system(`${a.name} left.`);
    await this.checkTempRoom();
    this.updateTemp();
    this.pushUsers();
    this.broadcast(this.snapshot());
  }
}
