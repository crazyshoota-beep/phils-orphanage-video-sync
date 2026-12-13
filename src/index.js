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

// Returns { uid, setCookie } — creates a guest account the first time someone visits.
async function ensureUser(env, request, url) {
  let uid = await readSession(env, request);
  if (uid) return { uid, setCookie: null };
  uid = "g_" + crypto.randomUUID();
  await userStub(env, uid).init({ name: makeName(), color: pick(COLORS) });
  return { uid, setCookie: await sessionCookie(env, url, uid) };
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
      const user = userStub(env, uid);
      const profile = await user.getProfile();
      await user.visit(code);
      const headers = new Headers(request.headers);
      headers.set("X-User", encodeURIComponent(JSON.stringify({ id: uid, name: profile.name, color: profile.color, avatar: profile.avatar || null })));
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
      return json({ id: uid, ...profile, guest: !profile.login && !profile.discord, discordEnabled: discordEnabled(env) }, setCookie ? { headers: { "Set-Cookie": setCookie } } : {});
    }
    if (path === "/api/me/rooms") {
      const uid = await readSession(env, request);
      if (!uid) return json([]);
      const user = userStub(env, uid);
      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        if (body.forget) await user.forget(String(body.forget));
      }
      const rooms = await user.listRooms();
      const infos = await Promise.all(rooms.map((r) => env.ROOMS.get(env.ROOMS.idFromName(r.code)).getInfo().catch(() => ({}))));
      return json(rooms.map((r, i) => ({ ...r, name: infos[i].name || "", closed: !!infos[i].closed })));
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
      const desc = "Join me to watch YouTube together, in sync.";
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
    rooms[code] = { code, lastVisited: Date.now(), firstVisited: rooms[code]?.firstVisited || Date.now() };
    const list = Object.values(rooms).sort((a, b) => b.lastVisited - a.lastVisited).slice(0, 50);
    await this.ctx.storage.put("rooms", Object.fromEntries(list.map((r) => [r.code, r])));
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
      this.tempId = null; // stand-in controller when no warden/mod is online (not saved)
      this.chat = (await this.ctx.storage.get("chat")) || [];
      this.hostId = (await this.ctx.storage.get("hostId")) || null;
      this.settings = (await this.ctx.storage.get("settings")) || { hostOnly: false };
      this.ownerId = (await this.ctx.storage.get("ownerId")) || null; // whoever opened the room first
      this.mods = (await this.ctx.storage.get("mods")) || [];
      this.bans = (await this.ctx.storage.get("bans")) || {};
      this.roomName = (await this.ctx.storage.get("roomName")) || "";
      this.closed = !!(await this.ctx.storage.get("closed"));
    });
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    let who = {};
    try { who = JSON.parse(decodeURIComponent(request.headers.get("X-User") || "")); } catch {}
    server.serializeAttachment({ id: null, uid: who.id, name: who.name, color: who.color, avatar: who.avatar || null, joinedAt: Date.now() });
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
  async getInfo() {
    return { name: this.roomName, closed: this.closed };
  }
  roleOf(id) {
    if (id === this.hostId) return "warden";
    if (this.mods.includes(id)) return "mod";
    if (id === this.tempId) return "temp";
    return null;
  }
  isStaff(id) {
    return id === this.hostId || this.mods.includes(id);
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
  snapshot() {
    return {
      type: "state",
      state: this.state,
      queue: this.queue,
      index: this.index,
      hostId: this.hostId,
      settings: this.settings,
      roomName: this.roomName,
      serverTime: Date.now(),
    };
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
    if (!list.length || this.hostId) return;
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
    return !!this.settings.openPlayback || this.isStaff(a.id);
  }
  // If no warden or mod is online, the person who's been here longest is the stand-in.
  updateTemp() {
    const list = this.users();
    const staffOn = list.some((u) => this.isStaff(u.id));
    let next = null;
    if (!staffOn && list.length) next = list.some((u) => u.id === this.tempId) ? this.tempId : list[0].id;
    if (next !== this.tempId) {
      this.tempId = next;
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
    try {
      const r = await fetch(endpoint, { headers: { "User-Agent": "Mozilla/5.0 PhilsOrphanageVideoSync" } });
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j.title === "string" ? j.title.slice(0, 200) : null;
    } catch { return null; }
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

    if (msg.type === "ping") {
      return this.send(ws, { type: "pong", t: msg.t, serverTime: Date.now() });
    }

    if (msg.type === "hello") {
      if (!a.uid) return;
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
      ws.serializeAttachment({ ...a, id });
      this.send(ws, { type: "welcome", you: id, chat: this.chat });
      if (!wasPresent) this.system(`${name} wandered in.`);
      await this.ensureHost();
      const changed = this.updateTemp();
      if (changed) this.broadcast(this.snapshot()); else this.send(ws, this.snapshot());
      this.pushUsers();
      return;
    }

    if (!a.id) return; // must say hello first

    switch (msg.type) {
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
        const pos = Number.isFinite(msg.position) ? Math.max(0, msg.position) : this.currentPosition();
        if (msg.type === "play") this.state.playing = true;
        if (msg.type === "pause") this.state.playing = false;
        this.state.position = pos;
        this.state.updatedAt = Date.now();
        await this.save("state");
        this.broadcast({ ...this.snapshot(), by: a.name, action: msg.type });
        return;
      }

      case "load": // play now
      case "queue_add": {
        if (!this.canEdit(a)) return this.send(ws, { type: "error", text: "Only the warden and mods can add videos." });
        if (this.queue.length >= MAX_QUEUE) return this.send(ws, { type: "error", text: "The playlist is full. Remove some videos first." });
        let item;
        const kind = msg.kind || (msg.url ? "file" : "youtube");
        if (kind === "vimeo") {
          const ref = String(msg.ref || "");
          if (!/^https:\/\/vimeo\.com\/\d+(\/[0-9a-f]+)?$/.test(ref)) return this.send(ws, { type: "error", text: "That Vimeo link doesn't look right." });
          const title = (await this.oembedTitle(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(ref)}`)) || "Vimeo video";
          item = { kind, ref, title, addedBy: a.name };
        } else if (kind === "soundcloud") {
          const ref = String(msg.ref || "");
          if (!/^https:\/\/soundcloud\.com\/[^\s?#]+$/.test(ref) || ref.length > 500) return this.send(ws, { type: "error", text: "That SoundCloud link doesn't look right." });
          const title = (await this.oembedTitle(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(ref)}`)) || "SoundCloud track";
          item = { kind, ref, title, addedBy: a.name };
        } else if (kind === "twitch") {
          const ref = String(msg.ref || "");
          const m = ref.match(/^(channel:[a-z0-9_]{3,25}|video:\d{1,15})$/);
          if (!m) return this.send(ws, { type: "error", text: "That Twitch link doesn't look right." });
          const [t, v] = ref.split(":");
          item = { kind, ref, title: t === "channel" ? `${v} on Twitch (live)` : `Twitch video ${v}`, addedBy: a.name };
        } else if (msg.url) {
          // Direct link to a media file (mp4, mp3, webm...): everyone's browser plays it itself.
          const url = String(msg.url).trim();
          let u;
          try { u = new URL(url); } catch {}
          if (!u || !/^https?:$/.test(u.protocol) || url.length > 2048) return this.send(ws, { type: "error", text: "That link doesn't look right." });
          const file = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "").slice(0, 200);
          item = { kind: "file", url, title: file || u.hostname, addedBy: a.name };
        } else {
          const videoId = String(msg.videoId || "");
          if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return this.send(ws, { type: "error", text: "That isn't a YouTube video." });
          const title = (await this.lookupTitle(videoId)) || videoId;
          item = { kind: "youtube", videoId, title, addedBy: a.name };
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
        if (!this.canEdit(a)) return;
        const i = msg.index | 0;
        if (i < 0 || i >= this.queue.length) return;
        this.queue.splice(i, 1);
        // Keep "what's next" pointing at the right video.
        if (i <= this.index) this.index -= 1;
        await this.save("queue", "index");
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
        const item = this.queue[nextIndex];
        if (item) {
          this.index = nextIndex;
          await this.setVideo(item);
          await this.save("index");
        } else {
          this.state.finished = true;
          this.state.playing = false;
          this.state.position = this.currentPosition();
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
        if (a.id !== this.hostId) return;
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
        if (a.id !== this.hostId) return;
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
        const actorIsTop = a.id === this.hostId;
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
        if (a.id !== this.hostId) return;
        const name = String(msg.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
        if (name === this.roomName) return;
        this.roomName = name;
        await this.ctx.storage.put("roomName", name);
        this.system(name ? `${a.name} named the room “${name}”.` : `${a.name} cleared the room name.`);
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
        if (a.id !== this.hostId) return;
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
        // Warden only: remove everyone and shut the room for good.
        if (a.id !== this.hostId) return;
        const ids = new Set(this.users().map((u) => u.id));
        for (const id of ids) this.boot(id, { type: "closed", by: a.name });
        await this.ctx.storage.deleteAll();
        await this.ctx.storage.put("closed", true);
        this.closed = true;
        this.state = { kind: "youtube", videoId: null, url: null, title: null, playing: false, position: 0, updatedAt: Date.now(), rate: 1 };
        this.queue = []; this.index = -1; this.chat = []; this.mods = []; this.bans = {}; this.roomName = ""; this.hostId = null; this.ownerId = null; this.tempId = null;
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
    // Is this person still connected in another tab?
    const still = this.ctx.getWebSockets().some((s) => s !== ws && s.deserializeAttachment()?.id === a.id);
    if (still) return;
    ws.serializeAttachment({ ...a, kicked: true }); // drop them from the list right away
    const others = this.users().filter((u) => u.id !== a.id);
    if (!others.length) {
      this.tempId = null;
      // Room is empty: pause so it doesn't "keep playing" while nobody is here.
      if (this.state.playing) {
        this.state.position = this.currentPosition();
        this.state.playing = false;
        this.state.updatedAt = Date.now();
        await this.save("state");
      }
      return;
    }
    this.system(`${a.name} left.`);
    this.updateTemp();
    this.pushUsers();
    this.broadcast(this.snapshot());
  }
}
