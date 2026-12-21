// Phils Orphanage Video Sync — client
const $ = (s) => document.querySelector(s);

// In-site confirmation box: askBox(title, text, okLabel) -> Promise<boolean>
function askBox(title, text, ok = "OK") {
  return new Promise((resolve) => {
    const m = document.getElementById("confirmModal");
    document.getElementById("cfTitle").textContent = title;
    document.getElementById("cfText").textContent = text;
    document.getElementById("cfOk").textContent = ok;
    m.hidden = false;
    const done = (v) => { m.hidden = true; document.removeEventListener("keydown", key); resolve(v); };
    const key = (e) => { if (e.key === "Escape") done(false); if (e.key === "Enter") done(true); };
    document.getElementById("cfOk").onclick = () => done(true);
    document.getElementById("cfCancel").onclick = () => done(false);
    m.onclick = (e) => { if (e.target === m) done(false); };
    document.addEventListener("keydown", key);
    setTimeout(() => document.getElementById("cfOk").focus(), 30);
  });
}

// ---------- tiny storage helpers ----------
const store = {
  get(k, d = null) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const COLORS = ["#c9b37e", "#c96a37", "#7fa35c", "#8fa8b8", "#b58bb0", "#d4d0be", "#c94d4d", "#6fb3a2", "#ff00cf", "#4f8fe8"];

// ---------- themes ----------
// Device themes (picked per device) and room themes (official rooms). Images can be dropped
// into /public/themes/<key>/ and referenced here.
const THEMES = {
  orphanage: { label: "Phil's Orphanage", name: ["Phils", "Orphanage"], icon: "/logo.png", bg: "/background.jpg", accent: "#b4432b", accentHi: "#cc5436", fade: 0.55, roomFade: 0.16, font: "title" },
  chickenhq: { label: "Int'l Chicken HQ", name: ["Int'l Chicken", "HQ"], icon: "/themes/chickenhq/icon.png", pixel: true, bg: "/themes/chickenhq/background.jpg", accent: "#ff8a00", accentHi: "#ffa53a", fade: 0.55, roomFade: 0.2, neon: true,
    bgCss: "radial-gradient(ellipse at 50% 20%, rgba(255,138,0,0.35), transparent 55%), radial-gradient(ellipse at 80% 90%, rgba(255,60,0,0.25), transparent 50%), linear-gradient(#1a0f05, #0b0704)" },
};
let roomThemeKey = null; // set while inside an official room that has its own theme
const deviceThemeKey = () => (THEMES[store.get("pov.theme")] ? store.get("pov.theme") : "orphanage");
function applyTheme() {
  const key = roomThemeKey && THEMES[roomThemeKey] ? roomThemeKey : deviceThemeKey();
  const t = THEMES[key];
  const root = document.documentElement.style;
  root.setProperty("--accent", t.accent);
  root.setProperty("--accent-hi", t.accentHi);
  document.body.dataset.theme = key;
  document.querySelectorAll(".tn1").forEach((e) => (e.textContent = t.name[0]));
  document.querySelectorAll(".tn2").forEach((e) => (e.textContent = t.name[1]));
  document.querySelectorAll(".tn-full").forEach((e) => (e.textContent = t.name.join(" ")));
  document.querySelectorAll(".theme-icon").forEach((img) => {
    img.classList.toggle("pixel", !!t.pixel);
    if (t.icon) { img.src = t.icon; img.hidden = false; img.nextElementSibling && img.nextElementSibling.classList.contains("icon-text") && img.nextElementSibling.remove(); }
    else {
      img.hidden = true;
      if (!(img.nextElementSibling && img.nextElementSibling.classList.contains("icon-text"))) {
        const s = document.createElement("span"); s.className = "icon-text " + (img.classList.contains("landing-logo") ? "big" : ""); img.after(s);
      }
      img.nextElementSibling.textContent = t.iconText || "★";
    }
  });
  const bg = document.querySelector(".bg-photo");
  bg.style.background = t.bg ? `#0b0d10 url("${t.bg}") center 35% / cover no-repeat` : t.bgCss || "#0b0d10";
  document.querySelector(".scene").style.opacity = document.body.classList.contains("in-room") || document.body.classList.contains("in-profile") ? t.roomFade : t.fade;
  const fav = document.querySelector('link[rel="icon"]'); if (fav && t.icon) fav.href = t.icon;
}
applyTheme();

// ---------- account (cookie session, created on first visit) ----------
let me = null;
const meReady = fetch("/api/me", { credentials: "same-origin" }).then((r) => r.json()).then((m) => { me = m; renderAccount(); return m; });

async function saveProfile(patch) {
  const r = await fetch("/api/me", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  me = await r.json();
  renderAccount();
  return me;
}

function fillAvatar(el, user = me) {
  el.innerHTML = "";
  if (!user) return;
  if (user.avatar) {
    const img = document.createElement("img"); img.src = user.avatar; img.alt = ""; el.appendChild(img);
    el.style.background = "#2a2a2a";
  } else {
    el.textContent = (user.name || "?").trim().charAt(0);
    el.style.background = user.color;
  }
}

function renderAccount() {
  if (!me) return;
  const btn = $("#avatarBtn");
  btn.classList.add("avatar");
  fillAvatar(btn);
  fillAvatar($("#menuAvatar"));
  $("#menuName").textContent = me.name;
  $("#menuSignIn").hidden = !me.guest;
  $("#menuDiscord").hidden = !(me.guest && me.discordEnabled);
  $("#menuSignOut").hidden = me.guest;
  $("#menuAccount").hidden = me.guest;
  $("#menuAdmin").hidden = !me.isAdmin;
}
$("#avatarBtn").addEventListener("click", (e) => { e.stopPropagation(); $("#accountMenu").hidden = !$("#accountMenu").hidden; });
document.addEventListener("click", (e) => { if (!$("#accountMenu").contains(e.target)) $("#accountMenu").hidden = true; });
async function signOut() {
  await fetch("/api/logout", { method: "POST" });
  location.href = "/";
}
$("#menuSignOut").addEventListener("click", signOut);

// Neon: colour + brightness (5-100%) -> border colour (--n) and glow colour (--ng)
function setNeon(el, hex, glow = 30) {
  if (!hex) { el.style.removeProperty("--n"); el.style.removeProperty("--ng"); return; }
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255, k = Math.max(5, Math.min(100, glow)) / 100;
  el.style.setProperty("--n", `rgba(${r},${g},${b},${(0.25 + 0.75 * k).toFixed(2)})`);
  el.style.setProperty("--ng", `rgba(${r},${g},${b},${k.toFixed(2)})`);
}

// ---------- Create room box (home page and My Rooms) ----------
const NEON = ["#ff3b3b", "#ff8a00", "#ffd600", "#39ff14", "#00e5ff", "#2f7bff", "#a259ff", "#ff2bd6", "#ffffff"];
let crType = "temp", crAccent = "";
function openCreate(type = "temp") {
  $("#createModal").hidden = false;
  $("#crErr").textContent = "";
  $("#crName").value = "";
  const maker = me && me.isMaker;
  $("#crPerm").hidden = !maker;
  $("#crOfficialBtn").hidden = !(me && me.isCreator);
  setCrType(maker ? type : "temp");
  setTimeout(() => $("#crName").focus(), 50);
}
function setCrType(t) {
  crType = t;
  document.querySelectorAll("#crType button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  $("#crAccentRow").hidden = t === "temp";
}
(function setupCreate() {
  document.querySelectorAll("#crType button").forEach((b) => (b.onclick = () => setCrType(b.dataset.t)));
  const box = $("#crAccents");
  crAccent = NEON[4];
  for (const c of NEON) {
    const b = document.createElement("button"); b.type = "button"; b.className = "swatch neon" + (c === crAccent ? " on" : ""); b.style.background = c; b.style.setProperty("--sw", c); b.title = c;
    b.onclick = () => { crAccent = c; box.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("on", x === b)); };
    box.append(b);
  }
  $("#crCancel").onclick = () => ($("#createModal").hidden = true);
  $("#createModal").addEventListener("click", (e) => { if (e.target.id === "createModal") $("#createModal").hidden = true; });
  $("#createForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#crName").value.replace(/\s+/g, " ").trim();
    if (crType === "temp") {
      location.href = `/r/${makeCode()}` + (name ? `?name=${encodeURIComponent(name)}` : "");
      return;
    }
    if (!name) { $("#crErr").textContent = "Permanent rooms need a name."; return; }
    const r = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, accent: crAccent, official: crType === "official" }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { $("#crErr").textContent = j.error || "Couldn't create the room."; return; }
    location.href = `/r/${j.code}` + (crType === "official" ? "?edit=1" : "");
  });
})();

// Shrink an image in the browser before uploading (like Discord does).
async function shrinkImage(file, kind) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const c = document.createElement("canvas");
  if (kind === "icon") {
    const s = Math.min(img.width, img.height), size = 256;
    c.width = c.height = size;
    c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
  } else {
    const scale = Math.min(1, 1920 / img.width);
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  }
  URL.revokeObjectURL(img.src);
  for (const q of [0.85, 0.75, 0.6, 0.45]) {
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", q));
    if (blob.size <= (kind === "icon" ? 280 : 1700) * 1024) return blob;
  }
  throw new Error("Couldn't make that image small enough.");
}

// Can I edit this room (from a room list)? Official: creators. Permanent: its maker or an admin.
function mayEdit(r) {
  if (!me || !r) return false;
  if (r.type === "official") return !!me.isCreator;
  if (r.type === "saved") return !!me.isAdmin || r.createdById === me.id;
  return false;
}
// A small ✎ button for room cards/rows that are links themselves.
function editBadge(code) {
  const b = document.createElement("span");
  b.className = "edit-badge"; b.textContent = "✎"; b.title = "Edit room";
  b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); location.href = `/r/${code}?edit=1`; });
  return b;
}

// ---------- Official rooms drop-down (top bar, every page) ----------
(function officialMenu() {
  const btn = $("#officialBtn"), list = $("#officialList");
  async function fill() {
    const rooms = (await fetch("/api/rooms").then((r) => r.json()).catch(() => [])).filter((r) => r.type === "official");
    list.innerHTML = "";
    if (!rooms.length) { list.innerHTML = "<div class='note' style='padding:10px 16px'>No official rooms yet.</div>"; return; }
    for (const r of rooms) {
      const a = document.createElement("a"); a.href = `/r/${r.code}`; a.className = "off-item";
      let dot;
      if (r.icon) { dot = document.createElement("img"); dot.src = r.icon; dot.alt = ""; dot.className = "off-icon"; dot.style.boxShadow = `0 0 0 1px ${r.accent || "#333"}`; }
      else { dot = document.createElement("span"); dot.className = "off-dot"; dot.style.background = r.accent || "var(--accent)"; dot.style.boxShadow = `0 0 8px ${r.accent || "transparent"}`; }
      const name = document.createElement("span"); name.className = "off-name"; name.textContent = r.name;
      const info = document.createElement("span"); info.className = "off-info"; info.textContent = r.viewers ? `${r.viewers} watching` : r.nowPlaying ? "▶" : "";
      a.append(dot, name, info);
      if (mayEdit(r)) a.append(editBadge(r.code));
      list.appendChild(a);
    }
  }
  btn.addEventListener("click", (e) => { e.stopPropagation(); const open = list.hidden; list.hidden = !open; if (open) fill(); });
  document.addEventListener("click", (e) => { if (!list.hidden && !list.contains(e.target) && e.target !== btn) list.hidden = true; });
})();

// ---------- routing ----------
const roomMatch = location.pathname.match(/^\/r\/([a-z0-9-]{3,32})\/?$/i);
if (roomMatch) initRoom(roomMatch[1].toLowerCase());
else if (/^\/me\/?$/.test(location.pathname)) initProfile();
else initLanding();

function makeCode() {
  const a = ["creaky", "dusty", "damp", "rusty", "hollow", "faded", "musty", "drafty", "crooked", "silent"];
  const b = ["attic", "cellar", "dorm", "chapel", "hallway", "stairwell", "boiler", "belltower", "pantry", "yard"];
  const r = (arr) => arr[Math.floor(Math.random() * arr.length)];
  return `${r(a)}-${r(b)}-${Math.floor(10 + Math.random() * 90)}`;
}
function makeName() {
  const a = ["Grubby", "Sooty", "Ragged", "Hungry", "Sneaky", "Dusty", "Scrappy", "Pale", "Quiet", "Lanky", "Muddy", "Shifty"];
  const b = ["Orphan", "Urchin", "Chimneysweep", "Ghost", "Waif", "Rascal", "Mouse", "Pickpocket", "Stray", "Ragamuffin"];
  const r = (arr) => arr[Math.floor(Math.random() * arr.length)];
  return r(a) + r(b);
}

function initLanding() {
  $("#landing").hidden = false;
  $("#createRoom").addEventListener("click", async () => { await meReady; openCreate("temp"); });
  loadChannels();
  document.querySelectorAll("#roomFilter button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#roomFilter button").forEach((x) => x.classList.toggle("on", x === b));
    roomFilter = b.dataset.f;
    renderChannels();
  }));
}

let channelList = [], roomFilter = "all";
async function loadChannels() {
  channelList = await fetch("/api/rooms").then((r) => r.json()).catch(() => []);
  await meReady;
  $("#channels").hidden = channelList.length === 0;
  document.querySelector('#roomFilter [data-f="yours"]').hidden = !channelList.some((r) => r.createdById === me.id);
  renderChannels();
}
function renderChannels() {
  const rooms = channelList.filter((r) => roomFilter === "all" || (roomFilter === "official" ? r.type === "official" : r.createdById === me.id));
  const grid = $("#roomGrid");
  grid.innerHTML = "";
  for (const r of rooms) {
    const a = document.createElement("a");
    a.href = `/r/${r.code}`;
    a.className = "room-card " + r.type;
    if (r.type === "official" && THEMES[r.theme]) a.style.setProperty("--accent", THEMES[r.theme].accent);
    if (r.accent) { a.classList.add("neon"); setNeon(a, r.accent, r.glow || 30); }
    const top = document.createElement("div"); top.className = "rc-top";
    if (r.icon) { const ic = document.createElement("img"); ic.src = r.icon; ic.alt = ""; ic.className = "rc-icon"; top.append(ic); }
    const name = document.createElement("div"); name.className = "rc-name"; name.textContent = r.name;
    const tag = document.createElement("span"); tag.className = "rc-tag"; tag.textContent = r.type === "official" ? "Official" : `by ${r.createdBy}`;
    if (r.accent && r.type === "official") tag.style.color = r.accent;
    top.append(name, tag);
    const now = document.createElement("div"); now.className = "rc-now";
    now.textContent = r.nowPlaying ? `▶ ${r.nowPlaying}` : "Nothing playing";
    const watch = document.createElement("div"); watch.className = "rc-watch";
    watch.textContent = r.viewers ? `${r.viewers} watching` : "Empty";
    a.append(top, now, watch);
    if (mayEdit(r)) { a.classList.add("has-edit"); a.append(editBadge(r.code)); }
    grid.appendChild(a);
  }
}

async function initRoom(code) {
  document.body.classList.add("in-room");
  applyTheme();
  $("#room").hidden = false;
  document.querySelectorAll(".room-only").forEach((el) => (el.hidden = false));
  await meReady;
  startRoom(code, me.name, me.color);
}

// ---------- profile page ----------
async function initProfile() {
  document.body.classList.add("in-profile");
  applyTheme();
  $("#profile").hidden = false;
  document.title = "Your account · Phils Orphanage Video Sync";
  const params = new URLSearchParams(location.search);
  const show = (tab) => {
    document.querySelectorAll(".ptabs button").forEach((b) => b.classList.toggle("active", b.dataset.ptab === tab));
    document.querySelectorAll("[data-pbody]").forEach((s) => (s.hidden = s.dataset.pbody !== tab));
    history.replaceState(null, "", `/me?tab=${tab}`);
    if (tab === "rooms") loadRooms();
    if (tab === "admin") loadAdmin();
  };
  document.querySelectorAll(".ptabs button").forEach((b) => b.addEventListener("click", () => show(b.dataset.ptab)));
  await meReady;

  const paint = () => {
    fillAvatar($("#pAvatar"));
    $("#pName").textContent = me.name;
    $("#nameView").textContent = me.name;
    $("#colorPick").value = me.color;
    $("#colorHex").textContent = me.color;
    $("#colorPill").style.background = me.color;
    $("#pSwatches").querySelectorAll(".swatch").forEach((s) => s.classList.toggle("on", s.dataset.c === me.color));
    const pv = $("#preview");
    pv.innerHTML = "";
    for (const line of ["Hi there!", "Choose a color you like 😊"]) {
      const d = document.createElement("div");
      const b = document.createElement("b"); b.style.color = me.color; b.textContent = me.name;
      d.append(b, document.createTextNode(": " + line));
      pv.appendChild(d);
    }
    renderAccountCard();
  };

  // Name: Edit -> input -> Save
  const editing = (on) => {
    $("#nameView").hidden = on; $("#nameEdit").hidden = !on;
    $("#nameEditBtn").hidden = on; $("#nameSaveBtn").hidden = !on;
    if (on) { $("#nameEdit").value = me.name; $("#nameEdit").focus(); $("#nameEdit").select(); }
  };
  $("#nameEditBtn").onclick = () => editing(true);
  $("#nameForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = $("#nameEdit").value.trim();
    if (v) await saveProfile({ name: v });
    editing(false); paint();
  });
  $("#nameEdit").addEventListener("keydown", (e) => { if (e.key === "Escape") editing(false); });

  // Colour: free picker plus quick swatches
  for (const c of COLORS) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "swatch"; b.dataset.c = c; b.style.background = c; b.title = c;
    b.onclick = async () => { me.color = c; paint(); await saveProfile({ color: c }); };
    $("#pSwatches").appendChild(b);
  }
  $("#colorPick").addEventListener("input", (e) => { me.color = e.target.value; paint(); });
  $("#colorPick").addEventListener("change", (e) => saveProfile({ color: e.target.value }).then(paint));

  // Room makers and admins can add saved/official rooms from My Rooms.
  if (me.isMaker) {
    $("#addRoomBar").hidden = false;
    $("#newRoomBtn").onclick = () => openCreate("saved");
  }
  const picker = $("#themePicker");
  for (const [key, t] of Object.entries(THEMES)) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "theme-opt" + (deviceThemeKey() === key ? " on" : "");
    b.style.setProperty("--c", t.accent);
    const sw = document.createElement("span"); sw.className = "theme-sw";
    if (t.icon) { const i = document.createElement("img"); i.src = t.icon; i.alt = ""; sw.append(i); } else sw.textContent = t.iconText || "★";
    b.append(sw, document.createTextNode(t.label));
    b.onclick = () => { store.set("pov.theme", key); picker.querySelectorAll(".theme-opt").forEach((x) => x.classList.toggle("on", x === b)); applyTheme(); };
    picker.appendChild(b);
  }
  paint();
  $("#adminTab").hidden = !me.isAdmin;
  const tabs = ["rooms", "settings", "account"].concat(me.isAdmin ? ["admin"] : []);
  show(tabs.includes(params.get("tab")) ? params.get("tab") : "rooms");
  if (params.get("error") === "discord") { const p = document.createElement("p"); p.className = "err discord"; p.textContent = "Discord sign-in didn't go through. Try again."; $("#accountCard").prepend(p); }
}

function renderAccountCard() {
  const card = $("#accountCard");
  const err = card.querySelector(".err.discord");
  card.innerHTML = "";
  if (err) card.appendChild(err);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const p = (text, cls) => card.appendChild(el("p", { textContent: text, className: cls || "" }));

  // small helper: a form that POSTs JSON and shows errors inline
  function authForm(title, fields, button, endpoint, onOk) {
    const box = el("form", { className: "auth-form" });
    box.append(el("h4", { textContent: title }));
    const inputs = {};
    for (const f of fields) {
      inputs[f.name] = el("input", { type: f.type || "text", placeholder: f.label, autocomplete: f.ac || "off", required: true, maxLength: f.max || 100 });
      box.append(inputs[f.name]);
    }
    const msg = el("p", { className: "err" });
    const btn = el("button", { type: "submit", className: "btn-solid", textContent: button });
    box.append(msg, btn);
    box.addEventListener("submit", async (e) => {
      e.preventDefault();
      msg.textContent = "";
      const data = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value]));
      if (data.confirm !== undefined && data.confirm !== (data.password ?? data.next)) { msg.textContent = "The passwords don't match."; return; }
      btn.disabled = true;
      const r = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      const j = await r.json().catch(() => ({}));
      btn.disabled = false;
      if (!r.ok) { msg.textContent = j.error || "Something went wrong."; return; }
      onOk(box);
    });
    return box;
  }

  p(`Site role: ${me.siteRole || "Member"}`, "role-line");
  if (me.guest) {
    p("You're a guest right now. This browser remembers you with a cookie, but if you clear your cookies or switch to another phone or PC, you'll come back as a new orphan.");
    p("Pick a username and password to keep your account on Cloudflare. You'll be able to sign in from any device, and your name, colour and rooms come with you.", "note");
    const grid = el("div", { className: "auth-grid" });
    grid.append(
      authForm("Create an account", [
        { name: "username", label: "Username", ac: "username", max: 20 },
        { name: "password", label: "Password (8+ characters)", type: "password", ac: "new-password" },
        { name: "confirm", label: "Confirm password", type: "password", ac: "new-password" },
      ], "Create account", "/api/register", () => location.reload()),
      authForm("Already have one?", [
        { name: "username", label: "Username", ac: "username", max: 20 },
        { name: "password", label: "Password", type: "password", ac: "current-password" },
      ], "Sign in", "/api/login", () => (location.href = "/me?tab=rooms"))
    );
    card.appendChild(grid);
    if (me.discordEnabled) {
      p("Or skip the password:", "note");
      const a = el("a", { href: "/api/auth/discord", className: "discord-btn" });
      a.innerHTML = $("#menuDiscord").querySelector("svg").outerHTML + "Sign in with Discord";
      card.appendChild(a);
    }
  } else {
    p(me.login ? `Signed in as @${me.login}.` : `Signed in with Discord as @${me.discord.username}.`);
    p("Sign in with the same details on any phone or PC to pick up where you left off.", "note");
    if (me.login) {
      card.appendChild(authForm("Change password", [
        { name: "current", label: "Current password", type: "password", ac: "current-password" },
        { name: "next", label: "New password (8+ characters)", type: "password", ac: "new-password" },
        { name: "confirm", label: "Confirm new password", type: "password", ac: "new-password" },
      ], "Change password", "/api/password", (box) => { box.reset(); box.querySelector(".err").textContent = "Password changed."; }));
    }
    const b = el("button", { className: "signout", textContent: "Sign out" });
    b.onclick = signOut; card.appendChild(b);
  }
}

async function loadAdmin() {
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // Discord bot box: only the two creators see it
  $("#botSection").hidden = !me.isCreator;
  $("#botStatus").textContent = me.botReady ? "The bot is set up. Add it to your servers, then register the commands once." : "The bot isn't connected yet: add DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN in Cloudflare.";
  $("#botInvite").hidden = !me.discordAppId;
  if (me.discordAppId) $("#botInvite").href = `https://discord.com/oauth2/authorize?client_id=${me.discordAppId}&scope=bot+applications.commands&permissions=2048`;
  $("#botRegister").disabled = !me.botReady;
  $("#botRegister").onclick = async () => {
    $("#botMsg").textContent = "Registering…";
    const r = await post("/api/admin/register-commands", {});
    const j = await r.json().catch(() => ({}));
    $("#botMsg").textContent = r.ok ? "Done! Type /sync in Discord (it can take a minute to appear)." : j.error || "Something went wrong.";
  };
  const rights = await fetch("/api/admin/rights").then((r) => r.json()).catch(() => []);
  const ul = $("#adminUsers"); ul.innerHTML = "";
  for (const u of rights) {
    const li = document.createElement("li");
    const n = document.createElement("span"); n.className = "an"; n.textContent = "@" + u.username;
    const b = document.createElement("span"); b.className = "badge " + (u.role === "maker" ? "yours" : "admin"); b.textContent = u.role === "creator" ? "creator" : u.role === "admin" ? "admin" : "can make rooms";
    li.append(n, b);
    if (!u.builtIn && (u.role !== "admin" || me.isCreator)) {
      const x = document.createElement("button"); x.className = "mini danger"; x.textContent = "remove";
      x.onclick = async () => { if (await askBox("Remove rights?", `Take website rights away from @${u.username}?`, "Remove")) { await post("/api/admin/remove-right", { id: u.id }); loadAdmin(); } };
      li.append(x);
    }
    ul.appendChild(li);
  }
  const rooms = await fetch("/api/rooms").then((r) => r.json()).catch(() => []);
  const rl = $("#adminRooms"); rl.innerHTML = "";
  $("#adminRoomsEmpty").hidden = rooms.length > 0;
  for (const r of rooms) {
    const li = document.createElement("li");
    const a = document.createElement("a"); a.href = `/r/${r.code}`; a.textContent = r.name; a.className = "an";
    const t = document.createElement("span"); t.className = "note"; t.textContent = r.type === "official" ? "official" : `permanent · by ${r.createdBy}`;
    const del = document.createElement("button"); del.className = "mini danger"; del.textContent = "delete";
    del.onclick = async () => {
      if (!(await askBox("Delete room?", `Delete “${r.name}”? Everyone in it is removed and its playlist is wiped.`, "Delete"))) return;
      await post("/api/admin/delete-room", { code: r.code });
      loadAdmin();
    };
    // Official rooms: only creators can edit or delete them.
    const mayManage = r.type !== "official" || me.isCreator;
    const ed = document.createElement("a"); ed.className = "ctl edit-link"; ed.href = `/r/${r.code}?edit=1`; ed.textContent = "✎ Edit";
    ed.hidden = !mayManage; del.hidden = !mayManage;
    li.append(a, t, ed, del);
    rl.appendChild(li);
  }
}

async function loadRooms() {
  const [history, all] = await Promise.all([
    fetch("/api/me/rooms").then((r) => r.json()).catch(() => []),
    fetch("/api/rooms").then((r) => r.json()).catch(() => []),
  ]);
  // Permanent rooms you made always show, even if you haven't been in them yet.
  const made = all.filter((r) => r.createdById === me.id && !history.some((h) => h.code === r.code))
    .map((r) => ({ code: r.code, name: r.name, type: r.type, alive: true, lastVisited: r.createdAt }));
  const rooms = made.concat(history).sort((a, b) => b.lastVisited - a.lastVisited);
  const mineCodes = new Set(all.filter((r) => r.createdById === me.id).map((r) => r.code));
  const ul = $("#myRooms");
  ul.innerHTML = "";
  $("#noRooms").hidden = rooms.length > 0;
  const typeLabel = { official: "Official", saved: "Permanent", temp: "Everyday" };
  for (const r of rooms) {
    const li = document.createElement("li");
    if (!r.alive) li.className = "gone";
    const name = r.name || r.code;
    let title;
    if (r.alive) { title = document.createElement("a"); title.href = `/r/${r.code}`; }
    else title = document.createElement("span");
    title.className = "room-title"; title.textContent = name;
    if (mineCodes.has(r.code)) { const y = document.createElement("span"); y.className = "badge yours"; y.textContent = "yours"; title.append(" ", y); }
    const meta = document.createElement("span"); meta.className = "when";
    const when = new Date(r.lastVisited).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    meta.textContent = r.alive ? `${typeLabel[r.type] || "Room"} · ${timeAgo(r.lastVisited)}` : `closed · you were there ${when}`;
    const x = document.createElement("button"); x.className = "mini"; x.textContent = "forget";
    x.hidden = mineCodes.has(r.code) && r.alive;
    const reg = all.find((x) => x.code === r.code);
    if (r.alive && reg && mayEdit(reg)) {
      const ed = document.createElement("a"); ed.className = "ctl edit-link"; ed.href = `/r/${r.code}?edit=1`; ed.textContent = "✎ Edit";
      x.hidden = mineCodes.has(r.code);
      li.append(title, meta, ed, x);
      ul.appendChild(li);
      continue;
    }
    x.onclick = async () => { await fetch("/api/me/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ forget: r.code }) }); loadRooms(); };
    li.append(title, meta, x);
    ul.appendChild(li);
  }
}
function timeAgo(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

function startRoom(code, name, color) {
  $("#roomCode").textContent = "";
  document.title = `${code} · Phils Orphanage Video Sync`;

  // ---- state ----
  let ws = null, retry = 0, retry0 = false, activated = false;
  let myId = null, ownerId = null, bans = [], stopped = false, roomName = "", curIndex = -1, roomType = "temp", leaveWarning = true, pendingName = null, roomAccent = "", roomGlow = 30, makersCanAdd = false, roomIconUrl = null, roomBgUrl = null;
  let state = null, queue = [], hostId = null, settings = {}, users = [];
  let clockOffset = 0, bestRtt = Infinity;
  let loadedId = null;
  let suppressUntil = 0, lastSent = 0, playTries = 0, pastEndKey = null;
  let lastCur = null, lastPoll = performance.now();

  const serverNow = () => Date.now() + clockOffset;
  const myRole = () => (users.find((u) => u.id === myId) || {}).role || null;
  const isTop = () => !!myId && (myId === hostId || myRole() === "admin"); // the warden, or a site admin
  const isStaff = () => isTop() || myRole() === "mod";
  const canControl = () => !!settings.openPlayback || isStaff() || myRole() === "temp"; // play, pause, scrub, pick from playlist
  const canEdit = () => (roomType === "official" ? isTop() : !!settings.openPlayback || isStaff()); // add, remove, reorder
  const canManage = () => (roomType === "official" ? !!(me && me.isCreator) : isTop()); // edit/delete the room itself
  const canAdd = () => canEdit() || (makersCanAdd && !!me && !!me.isMaker); // approved people can add in Entertainment
  const suppress = (ms = 1200) => { suppressUntil = performance.now() + ms; };
  const suppressed = () => performance.now() < suppressUntil;
  const expected = () => {
    if (!state) return 0;
    return state.playing ? state.position + ((serverNow() - state.updatedAt) / 1000) * (state.rate || 1) : state.position;
  };

  // ---- connection ----
  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/room/${encodeURIComponent(code)}/ws`);
    ws.onopen = () => {
      retry = 0;
      if (retry0) toast("Reconnected.");
      retry0 = false;
      send({ type: "hello" });
      bestRtt = Infinity;
      for (let i = 0; i < 5; i++) setTimeout(() => send({ type: "ping", t: Date.now() }), i * 250);
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      handle(m);
    };
    ws.onclose = () => {
      if (stopped) return;
      if (!retry0) toast("Connection lost, reconnecting…");
      retry0 = true;
      const wait = Math.min(10000, 500 * 2 ** retry++);
      setTimeout(connect, wait);
    };
  }
  // ?debug=1 shows a log of every playback step (for tracking down phone problems).
  const DEBUG = new URLSearchParams(location.search).has("debug");
  const dbgLines = [];
  let remoteDebug = false, dbgOut = [];
  const isPhone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  function dbg(t) {
    if (!DEBUG && !remoteDebug) return;
    const d = new Date();
    const line = `${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")} ${t}`;
    dbgOut.push(line + (isPhone ? " (phone)" : " (pc)"));
    if (!DEBUG) return;
    dbgLines.push(line);
    if (dbgLines.length > 40) dbgLines.shift();
    let box = document.getElementById("dbgBox");
    if (!box) { box = document.createElement("pre"); box.id = "dbgBox"; box.className = "dbg-box"; document.body.appendChild(box); box.onclick = () => box.classList.toggle("small"); }
    box.textContent = dbgLines.slice().reverse().join("\n");
  }
  setInterval(() => { if (dbgOut.length && ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: "dbg", lines: dbgOut.splice(0, 60) })); } }, 1500);
  function send(m) {
    if (m.type !== "ping" && m.type !== "dbg" && m.type !== "debug_on" && m.type !== "rtc") dbg(`SEND ${m.type}${m.position != null ? " @" + (+m.position).toFixed(1) : ""}`);
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
  }
  // Check in every 10s. The timer runs in a tiny worker because browsers slow down timers in background tabs,
  // and a tab left in the background must not get dropped from the room.
  const pingNow = () => send({ type: "ping", t: Date.now() });
  try {
    const tick = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 10000);"], { type: "text/javascript" })));
    tick.onmessage = pingNow;
  } catch { setInterval(pingNow, 10000); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { lastCur = null; applyState(true); } });
  // Tell the room straight away when this page goes (tab closed, navigated away, browser closed).
  window.addEventListener("pagehide", () => {
    try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: "leave" })); ws.close(1000, "left"); } } catch {}
  });

  function handle(m) {
    switch (m.type) {
      case "pong": {
        const now = Date.now();
        const rtt = now - m.t;
        if (rtt <= bestRtt) { bestRtt = rtt; clockOffset = m.serverTime + rtt / 2 - now; }
        break;
      }
      case "welcome":
        myId = m.you;
        myCid = m.cid || null;
        if (DEBUG) send({ type: "debug_on" });
        pendingName = new URLSearchParams(location.search).get("name");
        $("#chatLog").innerHTML = "";
        (m.chat || []).forEach(addChat);
        break;
      case "state":
        remoteDebug = !!m.debug;
        if (m.action === "speed" && m.by && m.state) toast(`${m.by} set the speed to ${m.state.rate}×`);
        dbg(`GOT ${m.state && m.state.playing ? "PLAYING" : "paused"} @${m.state ? (+m.state.position).toFixed(1) : "-"}${m.by ? " by " + m.by + " (" + m.action + ")" : ""}`);
        state = m.state; queue = m.queue; curIndex = typeof m.index === "number" ? m.index : -1; hostId = m.hostId; settings = m.settings;
        roomName = m.roomName || "";
        roomType = m.roomType || "temp";
        makersCanAdd = !!m.makersCanAdd;
        setNeon(document.body, m.accent || "", m.glow || 30);
        document.body.classList.toggle("room-neon", !!m.accent);
        roomAccent = m.accent || "";
        roomIconUrl = m.icon || null; roomBgUrl = m.bg || null;
        showRoomImages();
        roomGlow = m.glow || 30;
        // Official rooms tint the buttons with their own colour.
        if (roomType === "official" && m.accent) {
          document.documentElement.style.setProperty("--accent", m.accent);
          document.documentElement.style.setProperty("--accent-hi", m.accent);
        }
        // (Official room themes will be added here later; website themes never apply to rooms.)
        if (bestRtt === Infinity) clockOffset = m.serverTime - Date.now();
        renderQueue(); renderNowPlaying(); renderUsers();
        applyState(true);
        onScreenState(m.screen || null);
        break;
      case "rtc":
        onRtc(m.from, m.data);
        break;
      case "users":
        users = m.users; hostId = m.hostId; ownerId = m.ownerId; bans = m.bans || [];
        renderUsers();
        break;
      case "closed":
        stopped = true;
        leaveWarning = false;
        showRemoved(m.reason === "expired" ? "This room closed because the warden and mods left." : m.by ? `${m.by} closed this room.` : "This room has been closed.", false);
        setTimeout(() => (location.href = "/"), 6000);
        break;
      case "kicked":
      case "banned":
        stopped = true;
        showRemoved(m.type === "banned"
          ? "You're banned from this room."
          : `${m.by || "A moderator"} removed you from the room.`, m.type === "kicked");
        break;
      case "chat":
        addChat(m);
        break;
      case "error":
        toast(m.text);
        if (/sharing their screen/.test(m.text || "") && localStream && !(screenInfo && screenInfo.cid === myCid)) stopLocal();
        break;
    }
  }

  // ---- Players: YouTube embed, or a plain <video> for direct media links ----
  // Both are wrapped in the same small interface so the sync logic doesn't care which is in use.
  // One key per item, the same on the server: YouTube id, file URL, or "kind:ref" for Vimeo/SoundCloud/Twitch.
  const mediaKey = (st) => {
    if (!st) return null;
    if (!st.kind || st.kind === "youtube") return st.videoId || null;
    if (st.kind === "file") return st.url || null;
    return st.ref ? `${st.kind}:${st.ref}` : null;
  };
  const isLive = (st) => !!st && st.kind === "twitch" && String(st.ref || "").startsWith("channel:");
  const AUDIO_RE = /\.(mp3|wav|m4a|flac|aac|opus|oga)(\?|#|$)/i;
  const fileEl = $("#filePlayer");
  let ytPlayer = null, ytReadyFlag = false, ytState = -1;
  // "Peek": a paused YouTube video that has never played shows black, so play it muted for a moment
  // to draw the frame, then pause at the room's position. Nothing is sent to the room meanwhile.
  let ytPeek = null; // { at, wasMuted, timer }
  // Phones block YouTube playing with sound unless you tap inside the YouTube player itself.
  // If a play gets blocked, fall back to muted playback and offer a "Tap to unmute" button.
  let ytPlayAt = 0, ytAutoMuted = false;
  // Taps inside the YouTube frame can't be seen directly, but the page loses focus to the frame.
  // We grab focus back each time so every tap shows up. Pauses only count if someone tapped the video.
  let ytTapAt = -1e9, lastResyncAt = -1e9, preResyncPos = null;
  const focusSink = document.createElement("div"); focusSink.tabIndex = -1; focusSink.setAttribute("aria-hidden", "true");
  focusSink.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;outline:none;";
  document.body.appendChild(focusSink);
  // Touches on the built-in video player (direct links) count as touching the video too.
  document.addEventListener("pointerdown", (e) => { if (e.target.closest && e.target.closest(".player-frame")) ytTapAt = performance.now(); }, true);
  window.addEventListener("blur", () => {
    setTimeout(() => {
      const f = document.activeElement;
      if (f && f.tagName === "IFRAME" && f.closest && f.closest(".player-frame")) {
        ytTapAt = performance.now();
        // Take focus back into the page (window.focus() alone doesn't do it on phones), so the next tap shows up too.
        setTimeout(() => { try { if (document.activeElement === f) { focusSink.focus({ preventScroll: true }); } } catch {} }, 300);
      }
    }, 0);
  });
  function showUnmute(on) { const b = document.getElementById("unmuteBtn"); if (b) b.hidden = !on; }
  function ytStartPeek(at) {
    ytEndPeek(false);
    const wasMuted = ytPlayer.isMuted();
    ytPlayer.mute();
    ytPeek = { at, wasMuted, timer: setTimeout(() => ytEndPeek(true), 4000) };
    ytPlayer.seekTo(at, true);
    ytPlayer.playVideo();
  }
  function ytEndPeek(pause) {
    if (!ytPeek) return;
    const pk = ytPeek; ytPeek = null; clearTimeout(pk.timer);
    if (pause) { try { ytPlayer.pauseVideo(); ytPlayer.seekTo(pk.at, true); } catch {} }
    if (!pk.wasMuted) { try { ytPlayer.unMute(); } catch {} }
  }

  const ytReady = new Promise((res) => {
    if (window.YT && window.YT.Player) return res();
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); res(); };
  });
  const YT_STATE = () => ({ [YT.PlayerState.PLAYING]: "playing", [YT.PlayerState.PAUSED]: "paused", [YT.PlayerState.BUFFERING]: "buffering", [YT.PlayerState.ENDED]: "ended" });

  // The YouTube player is only ever created WITH the room's video in it, so nobody can end up
  // pressing play on an empty YouTube player (which plays YouTube's own default videos).
  const YTP = {
    ready: () => true,
    async load(st, start, playing) {
      await ytReady;
      if (!ytPlayer) {
        ytReadyFlag = false;
        ytPlayer = new YT.Player("player", {
          width: "100%", height: "100%", videoId: st.videoId,
          playerVars: { autoplay: playing ? 1 : 0, start: Math.floor(start), playsinline: 1, rel: 0, modestbranding: 1, enablejsapi: 1, origin: location.origin },
          events: {
            onReady: () => {
              ytReadyFlag = true;
              ytPlayer.seekTo(start, true);
              if (playing) { ytPlayAt = performance.now(); ytPlayer.playVideo(); } else ytStartPeek(start);
            },
            onPlaybackRateChange: (e) => { if (current === YTP) onRateChange(e.data); },
            onStateChange: (e) => {
              ytState = e.data;
              dbg(`YT ${({"-1":"unstarted",0:"ended",1:"PLAYING",2:"paused",3:"buffering",5:"cued"})[e.data] || e.data}${ytPeek ? " (peek)" : ""} t=${(ytPlayer.getCurrentTime() || 0).toFixed(1)}`);
              if (ytPeek) {
                if (e.data === YT.PlayerState.PLAYING) { const pk = ytPeek; setTimeout(() => { if (ytPeek === pk) ytEndPeek(true); }, 150); }
                return;
              }
              if (e.data === YT.PlayerState.PAUSED && current === YTP && state && state.playing && performance.now() - ytPlayAt < 2500) {
                // The browser stopped our play (not the user): retry muted, don't pause the room.
                if (!ytAutoMuted) {
                  ytAutoMuted = true; ytPlayAt = performance.now();
                  ytPlayer.mute(); showUnmute(true); ytPlayer.playVideo();
                } else { $("#tapHint").hidden = false; }
                return;
              }
              // A pause nobody tapped for (phone stopped it, tab in background...) must not pause the room.
              // A phone stopping the video by itself only ever happens right after we start it, so only a pause
              // within a few seconds of our own "play" (with no tap seen) is second-guessed. Any other pause is real.
              if (e.data === YT.PlayerState.PAUSED && state && state.playing && performance.now() - ytPlayAt < 3000 && performance.now() - ytTapAt > 2500) { dbg("ignored untapped pause (just after we started it)"); return; }
              if (e.data === YT.PlayerState.PLAYING) $("#unlock").hidden = true;
              const s = YT_STATE()[e.data]; if (s) notify(YTP, s);
            },
            onError: () => { if (current === YTP) toast("That YouTube video can't be played here (the uploader may have blocked embedding)."); },
          },
        });
        return;
      }
      if (!ytReadyFlag) return;
      if (playing) { ytPlayAt = performance.now(); ytPlayer.loadVideoById({ videoId: st.videoId, startSeconds: start }); }
      else { ytEndPeek(false); ytPlayer.loadVideoById({ videoId: st.videoId, startSeconds: start }); ytStartPeek(start); }
    },
    status: () => (!ytReadyFlag ? "idle" : ytPeek ? "paused" : YT_STATE()[ytPlayer.getPlayerState()] || "idle"),
    duration: () => { try { return ytReadyFlag ? ytPlayer.getDuration() || 0 : 0; } catch { return 0; } },
    getRate: () => { try { return ytReadyFlag ? ytPlayer.getPlaybackRate() || 1 : 1; } catch { return 1; } },
    setRate: (r) => { try { if (ytReadyFlag) ytPlayer.setPlaybackRate(r); } catch {} },
    time: () => (!ytReadyFlag ? 0 : ytPeek ? ytPeek.at : ytPlayer.getCurrentTime() || 0),
    seek: (t) => { if (!ytReadyFlag) return; if (ytPeek) ytPeek.at = t; ytPlayer.seekTo(t, true); },
    play: () => { if (ytReadyFlag) { ytEndPeek(false); ytPlayAt = performance.now(); ytPlayer.playVideo(); } },
    pause: () => { if (ytReadyFlag && !ytPeek) ytPlayer.pauseVideo(); },
    stop: () => { showUnmute(false); if (ytReadyFlag) { ytEndPeek(false); try { ytPlayer.stopVideo(); } catch {} } },
  };

  let fileWaiting = false;
  // X blocks other websites from playing its videos directly, so those go through the site's own server.
  function playableUrl(u) {
    try { if (new URL(u).hostname === "video.twimg.com") return "/api/xmedia?u=" + encodeURIComponent(u); } catch {}
    return u;
  }
  const FILEP = {
    ready: () => true,
    duration: () => (isFinite(fileEl.duration) ? fileEl.duration : 0),
    getRate: () => fileEl.playbackRate || 1,
    setRate: (r) => { fileEl.playbackRate = r; },
    load(st, start, playing) {
      fileEl.src = playableUrl(st.url);
      fileEl.currentTime = 0;
      const go = () => { try { fileEl.currentTime = start; } catch {} if (playing) FILEP.play(); };
      fileEl.addEventListener("loadedmetadata", go, { once: true });
      fileEl.load();
    },
    status() {
      if (fileEl.ended) return "ended";
      if (fileEl.paused) return "paused";
      return fileWaiting ? "buffering" : "playing";
    },
    time: () => fileEl.currentTime || 0,
    seek: (t) => { try { fileEl.currentTime = t; } catch {} },
    play: () => {
      fileOwnPlayAt = performance.now();
      const p = fileEl.play();
      if (p && p.catch) p.catch((err) => { if (err && err.name === "NotAllowedError") { activated = false; $("#unlock").hidden = false; } });
    },
    pause: () => fileEl.pause(),
    stop: () => { fileEl.pause(); fileEl.removeAttribute("src"); fileEl.load(); },
  };
  // A phone can keep restarting a video on its own (e.g. a page brought back from the background where the
  // video had been playing). If the room is paused, nobody here pressed play and the site didn't start it,
  // and it keeps happening, reload just the video, paused at the right spot (what a page refresh does).
  let fileOwnPlayAt = -1e9, fileSelfStarts = [];
  fileEl.addEventListener("play", () => {
    if (current !== FILEP || !state || state.playing) return;
    const now = performance.now();
    if (now - fileOwnPlayAt < 1500 || now - fileScrubAt < 1500 || !suppressed()) return; // ours, a drag, or a real press
    fileSelfStarts = fileSelfStarts.filter((t) => now - t < 10000);
    fileSelfStarts.push(now);
    dbg(`video started by itself (${fileSelfStarts.length})`);
    if (fileSelfStarts.length >= 3) {
      fileSelfStarts = [];
      dbg("video keeps starting by itself -> reloading it");
      suppress();
      FILEP.load(state, expected(), false);
    }
  });
  fileEl.addEventListener("playing", () => { fileWaiting = false; if (current === FILEP) onMediaState("playing"); });
  fileEl.addEventListener("waiting", () => { fileWaiting = true; });
  // Dragging a direct link's bar: the browser pauses the video while you drag and starts it again when you
  // let go. That's a seek, not someone pressing Pause then Play, so wait a moment before treating a pause as real.
  let fileScrubAt = -1e9, fileUserSeek = false, fileSeekSendT = null, filePauseAt = -1e9;
  // (fileOwnPlayAt / fileSelfStarts are declared above)
  fileEl.addEventListener("seeking", () => { if (current === FILEP && !suppressed()) { fileScrubAt = performance.now(); fileUserSeek = true; } });
  fileEl.addEventListener("pause", () => {
    if (current !== FILEP || fileEl.ended) return;
    if (suppressed()) return onMediaState("paused"); // ours: logged and ignored as usual
    filePauseAt = performance.now();
    setTimeout(() => {
      if (current !== FILEP || !fileEl.paused || fileEl.ended) return;
      if (fileEl.seeking || performance.now() - fileScrubAt < 700) { dbg("pause was a slider drag"); return; }
      onMediaState("paused");
    }, 350);
  });
  fileEl.addEventListener("seeked", () => {
    if (current !== FILEP || !fileUserSeek) return; // only drags by the person here, not the site's own seeks
    fileUserSeek = false;
    // A drag fires lots of little seeks: tell the room once the bar has stopped moving for a moment.
    clearTimeout(fileSeekSendT);
    fileSeekSendT = setTimeout(() => {
      if (current !== FILEP || fileEl.seeking) return;
      const cur = fileEl.currentTime;
      if (Math.abs(cur - expected()) < 0.6) return;
      lastCur = cur;
      dbg(`slider moved -> ${cur.toFixed(1)}`);
      userAction("seek", cur);
    }, 250);
  });
  fileEl.addEventListener("ended", () => { if (current === FILEP) onMediaState("ended"); });
  fileEl.addEventListener("ratechange", () => { if (current === FILEP) onRateChange(fileEl.playbackRate); });
  fileEl.addEventListener("error", () => {
    if (current === FILEP && fileEl.getAttribute("src")) toast("That link couldn't be played. It needs to point straight at a media file (mp4, webm, mp3…).");
  });

  // ---- Vimeo, SoundCloud and Twitch: their official embed players, loaded on first use ----
  const scriptCache = {};
  const loadScript = (src) => (scriptCache[src] ||= new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
  }));
  // Some embeds only report time now and then, so keep a small clock that runs between reports.
  const makeClock = () => ({
    t: 0, at: performance.now(), on: false,
    set(t, on) { this.t = t; this.at = performance.now(); if (on !== undefined) this.on = on; },
    get() { return this.t + (this.on ? (performance.now() - this.at) / 1000 : 0); },
  });
  const blocked = (e) => { if (e && e.name === "NotAllowedError") { activated = false; $("#unlock").hidden = false; } };
  function notify(P, st) { if (current === P) onMediaState(st); }

  // Vimeo
  let vimeo = null, vStatus = "idle";
  const vClock = makeClock();
  const VIMEOP = {
    ready: () => true,
    async load(st, start, playing) {
      await loadScript("https://player.vimeo.com/api/player.js");
      if (!vimeo) {
        vimeo = new Vimeo.Player("vimeoHost", { url: st.ref, autoplay: playing, playsinline: true });
        vimeo.on("play", () => { vStatus = "playing"; vClock.set(vClock.get(), true); notify(VIMEOP, "playing"); });
        vimeo.on("pause", (d) => { vStatus = "paused"; vClock.set(d.seconds, false); notify(VIMEOP, "paused"); });
        vimeo.on("ended", () => { vStatus = "ended"; vClock.set(vClock.get(), false); notify(VIMEOP, "ended"); });
        vimeo.on("timeupdate", (d) => vClock.set(d.seconds));
        vimeo.on("bufferstart", () => { if (vStatus === "playing") vStatus = "buffering"; });
        vimeo.on("bufferend", () => { if (vStatus === "buffering") vStatus = "playing"; });
        vimeo.on("error", (e) => {
          if (current === VIMEOP && e && /Privacy|NotFound|Password|Unsupported/i.test(e.name || "")) toast("That Vimeo video can't be played here (it may be private or not allow embedding).");
        });
      } else {
        await vimeo.loadVideo(st.ref).catch(() => {});
      }
      vStatus = "paused";
      vClock.set(start, false);
      vimeo.setCurrentTime(start).catch(() => {});
      if (playing) VIMEOP.play();
    },
    status: () => vStatus,
    time: () => vClock.get(),
    seek: (t) => { vClock.set(t); if (vimeo) vimeo.setCurrentTime(t).catch(() => {}); },
    play: () => { if (vimeo) vimeo.play().catch(blocked); },
    pause: () => { if (vimeo) vimeo.pause().catch(() => {}); },
    stop: () => { if (vimeo) vimeo.pause().catch(() => {}); vStatus = "idle"; },
  };

  // SoundCloud
  let sc = null, scStatus = "idle", scAfterLoad = null, scPendingSeek = 0, scRetry = null, scDur = 0;
  const scClock = makeClock();
  const SCP = {
    ready: () => true,
    async load(st, start, playing) {
      await loadScript("https://w.soundcloud.com/player/api.js");
      // SoundCloud ignores "play" and "jump to" until the track has really loaded, so: load it with its own
      // autoplay on when the room is playing, call it "starting" meanwhile (so we don't give up on it),
      // jump to the room's spot once it's actually playing, and nudge it once more if it hasn't started.
      clearTimeout(scRetry);
      // Forget the previous track's position straight away, so the new track starting doesn't look like a slider jump.
      scClock.set(start, false); lastCur = null;
      scAfterLoad = () => {
        if (scDur > 1 && start > scDur - 1) start = 0; // room's spot is past the end of this song: start it from the top
        scClock.set(start, false);
        if (playing) {
          scStatus = "buffering"; scPendingSeek = start;
          sc.play();
          scRetry = setTimeout(() => {
            if (current !== SCP || scStatus === "playing" || !state || !state.playing) return;
            dbg("soundcloud: nudge play"); sc.play();
            // Still nothing (phone blocked it)? Stop saying "starting" so the tap-to-start hint can show.
            scRetry = setTimeout(() => { if (current === SCP && scStatus === "buffering") { dbg("soundcloud: blocked"); scStatus = "paused"; } }, 2500);
          }, 1500);
        } else {
          // SoundCloud starts playing whenever it's moved, so while paused only remember the spot.
          scStatus = "paused"; scPendingSeek = start;
        }
      };
      const opts = "&visual=true&hide_related=true&show_comments=false&show_reposts=false&auto_play=" + (playing ? "true" : "false");
      if (!sc) {
        const f = $("#scFrame");
        f.src = "https://w.soundcloud.com/player/?url=" + encodeURIComponent(st.ref) + opts;
        sc = SC.Widget(f);
        const E = SC.Widget.Events;
        sc.bind(E.READY, () => { sc.getDuration((d) => { scDur = (d || 0) / 1000; }); if (scAfterLoad) scAfterLoad(); });
        sc.bind(E.PLAY, () => {
          scStatus = "playing"; clearTimeout(scRetry);
          if (scPendingSeek > 0.5) { const t = scPendingSeek; scPendingSeek = 0; sc.seekTo(t * 1000); scClock.set(t, true); }
          else if (scPendingSeek) { scPendingSeek = 0; }
          else scClock.set(scClock.get(), true);
          dbg("soundcloud: playing");
          notify(SCP, "playing");
        });
        sc.bind(E.PAUSE, (e) => { scStatus = "paused"; scClock.set(scPendingSeek > 0.5 ? scPendingSeek : (e && e.currentPosition || 0) / 1000, false); notify(SCP, "paused"); });
        sc.bind(E.FINISH, () => { scStatus = "ended"; scClock.set(scClock.get(), false); notify(SCP, "ended"); });
        sc.bind(E.PLAY_PROGRESS, (e) => scClock.set(e.currentPosition / 1000));
        sc.bind(E.ERROR, () => { if (current === SCP) toast("That SoundCloud track can't be played here."); });
      } else {
        scStatus = playing ? "buffering" : "paused";
        scDur = 0;
        sc.load(st.ref, { visual: true, hide_related: true, show_comments: false, auto_play: !!playing, callback: () => { sc.getDuration((d) => { scDur = (d || 0) / 1000; }); if (scAfterLoad) scAfterLoad(); } });
      }
    },
    status: () => scStatus,
    duration: () => scDur,
    time: () => scClock.get(),
    // SoundCloud's player starts playing whenever it's moved - even while paused. So when it isn't playing,
    // just remember the spot and jump there the moment it does play.
    seek: (t) => {
      scClock.set(t);
      if (!sc) return;
      if (scStatus === "playing") sc.seekTo(t * 1000);
      else scPendingSeek = t;
    },
    play: () => { if (sc) { if (scStatus !== "playing") scStatus = "buffering"; sc.play(); } },
    pause: () => { if (sc) sc.pause(); },
    stop: () => { if (sc) sc.pause(); scStatus = "idle"; },
  };

  // Twitch: live channels (everyone just watches live) and past broadcasts (synced like a video)
  let tw = null, twEnded = false;
  const TWP = {
    ready: () => true,
    async load(st, start, playing) {
      await loadScript("https://player.twitch.tv/js/embed/v1.js");
      const [type, val] = String(st.ref).split(":");
      twEnded = false;
      if (!tw) {
        const opts = { width: "100%", height: "100%", parent: [location.hostname], autoplay: playing, muted: false };
        if (type === "channel") opts.channel = val; else opts.video = val;
        tw = new Twitch.Player("twitchHost", opts);
        tw.addEventListener(Twitch.Player.PLAY, () => notify(TWP, "playing"));
        tw.addEventListener(Twitch.Player.PAUSE, () => notify(TWP, "paused"));
        tw.addEventListener(Twitch.Player.ENDED, () => { twEnded = true; notify(TWP, "ended"); });
        tw.addEventListener(Twitch.Player.READY, () => {
          if (type === "video" && start > 1) tw.seek(start);
          if (playing) tw.play(); else tw.pause();
        });
      } else {
        if (type === "channel") tw.setChannel(val); else tw.setVideo(val, start);
        if (playing) tw.play(); else tw.pause();
      }
    },
    status() {
      if (!tw) return "idle";
      if (twEnded || (tw.getEnded && tw.getEnded())) return "ended";
      return tw.isPaused() ? "paused" : "playing";
    },
    time: () => (tw && tw.getCurrentTime ? tw.getCurrentTime() || 0 : 0),
    seek: (t) => { if (tw && !isLive(state)) tw.seek(t); },
    play: () => { if (tw) tw.play(); },
    pause: () => { if (tw) tw.pause(); },
    stop: () => { if (tw) tw.pause(); },
  };

  let current = null;     // which player is active
  let lastStatus = "idle";
  const playerFor = (st) => ({ file: FILEP, vimeo: VIMEOP, soundcloud: SCP, twitch: TWP }[st && st.kind] || YTP);

  function showPlayer(kind) {
    $("#btnFull").hidden = kind !== "file"; // backup only: other players have their own fullscreen
    $("#ytWrap").hidden = kind !== "youtube";
    fileEl.hidden = kind !== "file";
    $("#vimeoHost").hidden = kind !== "vimeo";
    $("#scFrame").hidden = kind !== "soundcloud";
    $("#twitchHost").hidden = kind !== "twitch";
    const audio = kind === "file" && AUDIO_RE.test(state.url || "");
    $("#audioCard").hidden = !audio;
    if (audio) $("#audioTitle").textContent = state.title || "Audio";
  }

  function applyState(force = false) {
    const key = mediaKey(state);
    $("#emptyPlayer").hidden = !!key;
    $("#unlock").hidden = activated || !key || (current === YTP && !$("#tapHint").hidden);
    if (!key) {
      if (loadedId) { suppress(); if (current) current.stop(); loadedId = null; current = null; }
      showPlayer(null);
      return;
    }
    const P = playerFor(state);
    if (!P.ready()) return;
    const exp = expected();
    if (loadedId !== key) {
      if (current && current !== P) current.stop();
      current = P;
      loadedId = key;
      showPlayer(state.kind || "youtube");
      suppress(2500);
      playTries = 0; $("#tapHint").hidden = true;
      P.load(state, state.playing ? exp : state.position, state.playing);
      lastCur = null;
      return;
    }
    // Someone is dragging a direct link's bar right now: leave the video completely alone (no seeking it back,
    // no restarting it). Letting go sends the new spot to everyone.
    // (Also hold off for the split second after a pause, while we work out whether it was a drag.)
    if (P === FILEP && (fileEl.seeking || performance.now() - fileScrubAt < 1200 || performance.now() - filePauseAt < 450)) return;
    // A tab in the background doesn't steer its player (it catches up the moment it's shown again).
    if (document.hidden && !force) return;
    // A YouTube player that hasn't finished starting up (e.g. a tab sitting in the background) can't be
    // steered yet: leave it alone instead of retrying every couple of seconds.
    if (P === YTP && !ytReadyFlag) return;
    // Everyone plays at the room's speed.
    if (P.getRate && P.setRate) {
      const want = state.rate || 1;
      if (Math.abs(P.getRate() - want) > 0.01) { rateSetAt = performance.now(); P.setRate(want); dbg(`speed set to ${want}x`); }
    }
    const st = P.status();
    const cur = P.time();
    const tolerance = state.playing ? 1.0 : 0.4;
    // Gave up restarting this player (blocked, or waiting for a tap)? Don't keep nudging its bar along.
    const givenUp = state.playing && !(st === "playing" || st === "buffering") && playTries >= 2 && !force;
    // The room's spot can't be past the end of the video/song. If it is (e.g. the room's clock ran on while
    // nobody was watching), treat it as finished instead of trying to play beyond the end.
    const dur = P.duration ? P.duration() : 0;
    if (dur > 1 && !isLive(state) && exp > dur + 1) {
      if (state.playing && pastEndKey !== key) { pastEndKey = key; dbg(`room spot ${exp.toFixed(1)} is past the end (${dur.toFixed(1)})`); send({ type: "ended", key, position: dur }); }
      return;
    }
    // A video sitting at its end can't go any further: don't keep seeking it towards a time past the end.
    const atEnd = st === "ended" && exp >= cur - 0.5;
    if (!isLive(state) && !atEnd && !givenUp && Math.abs(cur - exp) > tolerance && (force || st !== "buffering")) {
      dbg(`resync seek ${cur.toFixed(1)} -> ${exp.toFixed(1)}`);
      lastResyncAt = performance.now(); preResyncPos = cur;
      suppress();
      P.seek(exp);
      lastCur = exp;
    }
    const isPlaying = st === "playing" || st === "buffering";
    if (state.playing && !isPlaying && (st !== "ended" || cur - exp > 1)) {
      // Phones can refuse to start a video that wasn't tapped directly. Try a couple of times,
      // then stop hammering it and ask for a tap on the video itself.
      if (playTries < 2 || force) { playTries++; dbg(`try play #${playTries} (status ${st})`); suppress(); P.play(); }
      else { if ($("#tapHint").hidden) dbg("gave up -> tap hint"); $("#tapHint").hidden = false; if (current === YTP) $("#unlock").hidden = true; }
    }
    if (isPlaying || !state.playing) { playTries = 0; $("#tapHint").hidden = true; }
    // Only stop a video that is actually playing. "Buffering" while the room is paused is usually
    // someone pressing Play on the video itself - let it start; the "playing" event then plays it for everyone.
    if (!state.playing && st === "playing") { dbg("room paused -> pause here"); suppress(); P.pause(); }
  }

  // Called by either player when its state changes.
  // Someone changed the speed in the player's own settings (e.g. YouTube's 0.5x / 2x).
  let rateSetAt = 0;
  function onRateChange(r) {
    if (!mediaKey(state) || !r) return;
    const want = state.rate || 1;
    if (Math.abs(r - want) < 0.01) return;
    if (performance.now() - rateSetAt < 1500) return; // that was us applying the room's speed
    if (!canControl()) { noControlToast(); rateSetAt = performance.now(); current && current.setRate && current.setRate(want); return; }
    dbg(`speed changed to ${r}x`);
    const pos = current ? current.time() : expected();
    state.rate = r; state.position = pos; state.updatedAt = serverNow();
    send({ type: "rate", rate: r, position: pos });
  }
  function onMediaState(st) {
    dbg(`media ${st}${suppressed() ? " (suppressed)" : ""}`);
    // Some players (SoundCloud) say "paused" a moment before "finished" at the end of a track. A pause in the
    // last second isn't someone pressing Pause - let the "finished" that follows move the playlist on.
    if (st === "paused" && current && current.duration) {
      const d = current.duration();
      if (d > 1 && current.time() >= d - 1.2) { dbg("pause at the very end: waiting for finish"); return; }
    }
    const prev = lastStatus;
    lastStatus = st;
    if (st === "ended") { send({ type: "ended", key: mediaKey(state), position: current ? current.time() : undefined }); return; }
    if (!mediaKey(state) || suppressed() || !current) return;
    const cur = current.time();
    // Someone who can't control playback tapped play on the video itself: stop it the moment it starts
    // loading (before it actually plays) and put it back on the room's spot.
    if (!canControl() && !state.playing && (st === "buffering" || st === "playing")) {
      suppress(); current.pause(); current.seek(state.position);
      noControlToast();
      return;
    }
    if (st === "playing" && !state.playing) userAction("play", cur);
    else if (st === "paused" && state.playing && prev === "playing") userAction("pause", cur);
  }

  let noControlAt = -1e9;
  function noControlToast() {
    if (performance.now() - noControlAt < 4000) return; // once is enough, not on every tap
    noControlAt = performance.now();
    toast("Only the warden, mods or whoever's in charge can control playback.");
  }
  function userAction(type, position) {
    if (!canControl()) { noControlToast(); applyState(true); return; }
    lastSent = performance.now();
    // Update locally right away so the drift loop doesn't fight the user.
    state = { ...state, position, updatedAt: serverNow(), playing: type === "play" ? true : type === "pause" ? false : state.playing };
    send({ type, position });
    renderNowPlaying();
  }

  // Poll loop: detects scrubbing and corrects drift.
  setInterval(() => {
    const now = performance.now();
    const dt = (now - lastPoll) / 1000;
    lastPoll = now;
    const key = mediaKey(state);
    if (!key || loadedId !== key || !current || !current.ready()) return;
    const st = current.status();
    const cur = current.time();
    const advancing = st === "playing";
    // While a just-made jump is settling (suppressed) only a big move can be a person dragging the slider;
    // small wobbles then are the player settling. Outside that, any move counts.
    const settling = suppressed();
    if (current === FILEP && (fileEl.seeking || now - fileScrubAt < 1500)) { lastCur = cur; return; } // the seeked handler deals with drags
    if (!isLive(state) && lastCur !== null && now - lastSent > 800) {
      const jump = cur - lastCur - (advancing ? dt : 0);
      const thr = settling ? 5 : advancing ? 1.5 : 0.5; // when paused, any slider move counts
      if (Math.abs(jump) > thr && Math.abs(cur - expected()) > thr) {
        lastCur = cur;
        // Only a real slider drag counts: someone must have touched the video recently.
        // Otherwise it's the player jumping by itself (e.g. a phone undoing a resync) - never broadcast that.
        // Also trust it when this player is working normally (not blocked, not just resynced by us):
        // the phantom jumps only ever came from a phone undoing a resync while its playback was blocked.
        // A phone undoing our resync jumps back to exactly where it was just before it - only that is suspicious.
        const undoingResync = preResyncPos !== null && now - lastResyncAt < 4000 && Math.abs(cur - preResyncPos) < 1.5;
        const healthy = playTries === 0 && $("#tapHint").hidden && !ytAutoMuted && !undoingResync;
        // A snap straight back to where it was just before we moved it is the player undoing our move
        // (phones do this with paused YouTube videos) - never pass that on, even right after a tap.
        const fullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);
        if (!undoingResync && (now - ytTapAt < 8000 || healthy || fullscreen || document.pictureInPictureElement)) { dbg(`slider moved ${(cur - jump).toFixed(1)} -> ${cur.toFixed(1)}`); userAction("seek", cur); return; }
        dbg(undoingResync ? `ignored snap-back to ${cur.toFixed(1)} (player undoing a resync)` : `ignored untouched jump to ${cur.toFixed(1)}`);
        if (undoingResync) {
          // Put it straight back on the room's spot and keep watching for further snap-backs.
          const exp = expected();
          suppress(); current.seek(exp); lastCur = exp; lastResyncAt = now;
          return;
        }
      }
    }
    lastCur = cur;
    // Safety net: if the YouTube embed ends up on a different video (e.g. someone clicked a
    // suggested video inside the player), snap it back to the room's video.
    if (current === YTP && ytReadyFlag && !suppressed() && ytPlayer.getVideoData) {
      const vid = (ytPlayer.getVideoData() || {}).video_id;
      if (vid && vid !== state.videoId) { loadedId = null; applyState(true); return; }
    }
    if (!suppressed()) applyState();
    const lbl = state.playing && (localPlaying() || isLive(state)) ? "Pause" : "Play";
    if ($("#btnPlayPause").textContent !== lbl) $("#btnPlayPause").textContent = lbl;
  }, 500);

  // ---- UI ----
  function renderNowPlaying() {
    const has = !!mediaKey(state);
    $("#npTitle").textContent = has ? state.title || mediaKey(state) : "Nothing playing";
    $("#btnPlayPause").disabled = !has || !canControl();
    $("#btnPlayPause").textContent = has && state.playing && (localPlaying() || isLive(state)) ? "Pause" : "Play";
    $("#btnNext").disabled = !canControl() || !mediaKey(state); // always skippable when something's on
    for (const [id, on] of [["#btnLoopVideo", settings.loopVideo], ["#btnLoopPlaylist", settings.loopPlaylist]]) {
      $(id).classList.toggle("on", !!on);
      $(id).disabled = !canControl();
    }
    $("#plSummary").textContent = queue.length ? `${queue.length} video${queue.length === 1 ? "" : "s"}${state && state.finished ? " · finished" : ""}` : "";
    $("#playNow").disabled = !canEdit();
    $("#addToList").disabled = !canAdd();
    $("#urlInput").disabled = !canAdd();
    $("#urlInput").placeholder = canAdd() ? "Enter media url here" : roomType === "official" ? "Only admins can add videos here" : "Only the warden and mods can add videos";
    fileEl.controls = canControl();
    // PiP works for direct video files (not audio, and not YouTube/Vimeo/Twitch embeds)
    $("#btnPip").hidden = !(state && state.kind === "file" && !AUDIO_RE.test(state.url || "") && document.pictureInPictureEnabled);
  }

  let dragActive = false, queueSig = "";
  function renderQueue(forceDraw = false) {
    const ol = $("#queueList");
    // Never redraw while a card is being dragged (it would pull the card out from under you), and don't
    // redraw when nothing in the list has changed (a redraw between press and release eats the click).
    if (dragActive) return;
    const sig = JSON.stringify([queue.map((q) => [q.videoId || q.url || q.ref, q.title, q.thumb || "", q.addedBy || ""]), curIndex, canEdit(), canControl(), !!(me && me.isMaker), myId]);
    if (!forceDraw && sig === queueSig && ol.children.length === queue.length) return;
    queueSig = sig;
    ol.innerHTML = "";
    $("#queueCount").textContent = queue.length ? queue.length : "";
    $("#queueEmpty").hidden = queue.length > 0;
    queue.forEach((item, i) => {
      const li = document.createElement("li");
      li.dataset.index = i;
      if (i === curIndex) li.className = "now";
      if (canEdit() && queue.length > 1) {
        const grip = document.createElement("span"); grip.className = "grip"; grip.textContent = "⠿"; grip.title = "Drag to reorder";
        grip.addEventListener("pointerdown", (e) => { e.stopPropagation(); startDrag(e, li, i); });
        li.append(grip);
        li.classList.add("draggable");
        // The whole card can be picked up too: with a mouse once it moves a little,
        // on a phone with a short press-and-hold (so normal swiping still scrolls the list).
        li.addEventListener("contextmenu", (e) => e.preventDefault());
        li.addEventListener("selectstart", (e) => e.preventDefault());
        li.addEventListener("pointerdown", (e) => {
          if (e.button !== 0 || e.target.closest("button")) return;
          const sx = e.clientX, sy = e.clientY, touch = e.pointerType !== "mouse";
          let timer = null, done = false;
          const begin = () => {
            if (done) return; done = true; cleanup();
            if (touch) {
              const block = (ev) => ev.preventDefault();
              document.addEventListener("touchmove", block, { passive: false });
              const off = () => { document.removeEventListener("touchmove", block); document.removeEventListener("pointerup", off); document.removeEventListener("pointercancel", off); };
              document.addEventListener("pointerup", off); document.addEventListener("pointercancel", off);
              if (navigator.vibrate) navigator.vibrate(15);
            }
            startDrag({ clientX: sx, clientY: sy, preventDefault() {} }, li, i);
          };
          const mv = (ev) => {
            const d = Math.hypot(ev.clientX - sx, ev.clientY - sy);
            if (!touch && d > 4) begin();
            else if (touch && d > 8) { done = true; cleanup(); } // it's a scroll, not a pick-up
          };
          const cancel = () => { done = true; cleanup(); };
          const cleanup = () => { clearTimeout(timer); document.removeEventListener("pointermove", mv); document.removeEventListener("pointerup", cancel); document.removeEventListener("pointercancel", cancel); };
          document.addEventListener("pointermove", mv); document.addEventListener("pointerup", cancel); document.addEventListener("pointercancel", cancel);
          if (touch) timer = setTimeout(begin, 280);
          else e.preventDefault(); // no text selection on the card
        });
      }
      let img;
      if (item.thumb) {
        img = document.createElement("img");
        img.src = item.thumb; img.alt = ""; img.loading = "lazy"; img.draggable = false;
        img.onerror = () => { img.replaceWith(Object.assign(document.createElement("div"), { className: "file-thumb " + item.kind, textContent: item.kind === "vimeo" ? "V" : "♪" })); };
      } else if (item.kind === "twitch" && /^channel:/.test(item.ref || "")) {
        // Twitch's own live preview picture of the stream (refreshed every few minutes; grey "offline" image when not live).
        const login = item.ref.slice(8).toLowerCase();
        img = document.createElement("img");
        img.src = `https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(login)}-320x180.jpg?t=${Math.floor(Date.now() / 300000)}`;
        img.alt = ""; img.loading = "lazy"; img.draggable = false;
        img.onerror = () => { img.replaceWith(Object.assign(document.createElement("div"), { className: "file-thumb twitch", textContent: "◉" })); };
      } else if (item.kind === "file") {
        // Direct links: a simple video-frame or music picture instead of a bare symbol.
        const audio = AUDIO_RE.test(item.url || "");
        img = document.createElement("div"); img.className = "file-thumb direct" + (audio ? " audio" : "");
        img.innerHTML = audio
          ? '<svg viewBox="0 0 24 24"><path d="M9 17.5a2.5 2.5 0 1 1-2-2.45V5l11-2v10.5a2.5 2.5 0 1 1-2-2.45V6.4L9 7.7z"/></svg>'
          : '<svg viewBox="0 0 24 24"><path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v2h2V7zm0 4v2h2v-2zm0 4v2h2v-2zm12-8v2h2V7zm0 4v2h2v-2zm0 4v2h2v-2zM10 9v6l5-3z"/></svg>';
      } else if (item.kind && item.kind !== "youtube") {
        img = document.createElement("div"); img.className = "file-thumb " + item.kind;
        img.textContent = { vimeo: "V", soundcloud: "♪", twitch: "◉" }[item.kind] || "▶";
      } else {
        img = document.createElement("img");
        img.src = `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`; img.alt = ""; img.loading = "lazy"; img.draggable = false;
      }
      const info = document.createElement("div");
      const t = document.createElement("div"); t.className = "qt"; t.textContent = item.title;
      const by = document.createElement("div"); by.className = "qby";
      by.textContent = i === curIndex ? "▶ now playing" : item.addedBy ? `added by ${item.addedBy}` : "";
      info.append(t, by);
      const acts = document.createElement("div"); acts.className = "qa";
      if (canEdit() || (makersCanAdd && me && me.isMaker && item.addedById === myId)) {
        const x = document.createElement("button"); x.className = "mini q-x"; x.textContent = "✕"; x.title = "Remove from playlist";
        x.onclick = async () => { if (await askBox("Remove video?", `Remove “${item.title}” from the playlist?`, "Remove")) send({ type: "queue_remove", index: i }); };
        acts.append(x);
      }
      if (canControl() && i !== curIndex) {
        const p = document.createElement("button"); p.className = "mini q-play"; p.textContent = "▶"; p.title = "Play this";
        p.onclick = () => send({ type: "queue_play", index: i });
        acts.append(p);
      }
      li.append(img, info, acts);
      ol.appendChild(li);
    });
  }

  // Drag-to-reorder with pointer events, so it works with a mouse and on phones.
  // Graphical drag: the grabbed card follows the pointer and the others slide out of the way.
  function startDrag(e, li, from) {
    e.preventDefault();
    const ol = $("#queueList");
    const items = [...ol.children];
    const rects = items.map((x) => x.getBoundingClientRect());
    const gap = items.length > 1 ? rects[1].top - rects[0].bottom : 6;
    const slot = rects[from].height + gap;
    const r0 = rects[from];
    const grabX = e.clientX - r0.left, grabY = e.clientY - r0.top;
    const scroll0 = ol.scrollTop;
    // A floating copy of the card follows the pointer anywhere on the page.
    const ghost = li.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.classList.remove("now");
    Object.assign(ghost.style, { width: r0.width + "px", height: r0.height + "px", left: r0.left + "px", top: r0.top + "px" });
    document.body.append(ghost);
    requestAnimationFrame(() => ghost.classList.add("up"));
    // The card's spot in the list becomes an empty slot that slides to where it will land.
    li.classList.add("drag-slot");
    items.forEach((x) => { x.classList.add("shifting"); });
    document.body.classList.add("dragging-card");
    dragActive = true;
    let to = from, lastX = e.clientX, tilt = 0;
    const move = (ev) => {
      const x = ev.clientX - grabX, y = ev.clientY - grabY;
      // Lean a little in the direction of movement, like picking up a real card.
      tilt = Math.max(-6, Math.min(6, tilt * 0.7 + (ev.clientX - lastX) * 0.6));
      lastX = ev.clientX;
      ghost.style.transform = `translate(${x - r0.left}px, ${y - r0.top}px) rotate(${tilt}deg)`;
      const centre = y + r0.height / 2 + (ol.scrollTop - scroll0);
      to = from;
      for (let i = 0; i < rects.length; i++) {
        if (i === from) continue;
        const mid = rects[i].top + rects[i].height / 2;
        if (i > from && centre > mid) to = Math.max(to, i);
        if (i < from && centre < mid) to = Math.min(to, i);
      }
      items.forEach((it, i) => {
        let shift = 0;
        if (it === li) shift = (to - from) * slot;
        else if (from < to && i > from && i <= to) shift = -slot;
        else if (from > to && i < from && i >= to) shift = slot;
        it.style.transform = shift ? `translateY(${shift}px)` : "";
      });
      const box = ol.getBoundingClientRect();
      if (ev.clientY < box.top + 30) ol.scrollTop -= 8;
      else if (ev.clientY > box.bottom - 30) ol.scrollTop += 8;
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      // Drop: the card glides into its new slot, then the list redraws.
      ghost.classList.add("dropping"); ghost.classList.remove("up");
      if (li.isConnected) {
        const target = li.getBoundingClientRect();
        ghost.style.transform = `translate(${target.left - r0.left}px, ${target.top - r0.top}px) rotate(0deg)`;
      } else ghost.style.opacity = "0"; // list changed underneath: just fade out where it is
      setTimeout(() => {
        ghost.remove();
        document.body.classList.remove("dragging-card");
        if (to !== from) {
          const [moved] = queue.splice(from, 1);
          queue.splice(to, 0, moved);
          if (curIndex === from) curIndex = to;
          else if (from < curIndex && to >= curIndex) curIndex -= 1;
          else if (from > curIndex && to <= curIndex) curIndex += 1;
          send({ type: "queue_move", from, to });
        }
        dragActive = false;
        renderQueue(true);
      }, 170);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
  }

  $("#viewersMini").onclick = () => {
    const open = !document.body.classList.contains("show-viewers");
    document.body.classList.toggle("show-viewers", open);
    if (open) { const t = document.querySelector('.tab[data-tab="chat"]'); if (t && !t.classList.contains("active")) t.click(); }
  };
  const ROLE_LABEL = { warden: "warden", admin: "admin", mod: "mod", temp: "in charge" };
  let myLastRole;
  function renderUsers() {
    if (typeof updateScreenBtn === "function") try { updateScreenBtn(); } catch {}
    // Tell this person straight away when their role changes.
    const mine = users.find((u) => u.id === myId);
    const role = mine ? mine.role || "" : undefined;
    if (myLastRole !== undefined && role !== undefined && role !== myLastRole) {
      if (role === "mod") toast("You're now a mod: you can control playback.");
      else if (role === "warden") toast("You're now the warden of this room.");
      else if (role === "temp") toast("You're in charge of playback for now.");
      else if (myLastRole === "mod") toast("You're no longer a mod.");
    }
    if (role !== undefined) myLastRole = role;
    const ul = $("#userList");
    ul.innerHTML = "";
    $("#userCount").textContent = users.length; $("#userCountMini").textContent = users.length;
    for (const u of users) {
      const li = document.createElement("li");
      const n = document.createElement("span"); n.className = "uname"; n.textContent = u.name + (u.id === myId ? " (you)" : "");
      li.append(n);
      if (u.role) { const b = document.createElement("span"); b.className = "badge " + u.role; b.textContent = ROLE_LABEL[u.role]; li.append(b); }
      if (canModerate(u)) {
        li.classList.add("clickable");
        li.title = "Moderate " + u.name;
        li.onclick = (e) => { e.stopPropagation(); openUserMenu(u, li); };
      }
      const bar = document.createElement("span"); bar.className = "bar"; bar.style.background = u.color;
      li.append(bar);
      ul.appendChild(li);
    }
    // settings panel bits
    $("#openPlayback").checked = !!settings.openPlayback;
    $("#openPlayback").disabled = !isTop();
    $("#closeRoom").hidden = !canManage();
    $("#closeRoom").textContent = roomType === "temp" ? "Close room" : "Delete room";
    const canShare = true; // everyone can share a room
    $("#copyLink").hidden = !canShare;
    $("#emptyInvite").hidden = !canShare;
    if (!canShare) $("#sharePop").hidden = true;
    $("#hostHint").textContent = isTop() ? "You're the warden of this room." : myRole() === "mod" ? "You're a moderator here. Only the warden can change room settings." : "Only the warden can change room settings.";
    const bl = $("#banList");
    bl.innerHTML = "";
    $("#banSection").hidden = !isStaff();
    $("#banEmpty").hidden = bans.length > 0;
    for (const b of bans) {
      const li = document.createElement("li");
      const n = document.createElement("span"); n.textContent = b.name;
      const x = document.createElement("button"); x.className = "mini"; x.textContent = "unban";
      x.onclick = () => send({ type: "unban", id: b.id });
      li.append(n, x); bl.appendChild(li);
    }
    renderRoomName();
    renderNowPlaying();
    renderQueue();
  }


  // Last warden/mod in an everyday room: explain what leaving does, and confirm in-page.
  const lastStaff = () => roomType === "temp" && isStaff() && users.filter((u) => u.role === "warden" || u.role === "mod" || u.role === "admin").length <= 1;
  function leaveMessage() {
    return users.length > 1
      ? "You're the last warden or mod here. If you leave, everyone else gets 5 minutes. Then the room closes and is wiped, unless you or a mod comes back. Make someone a mod first if you want it to keep going."
      : "You're the only one here. If you leave, this room closes and is wiped after 5 minutes.";
  }
  function askLeave(go) {
    if (!lastStaff() || stopped) return go();
    $("#leaveText").textContent = leaveMessage();
    $("#leaveModal").hidden = false;
    $("#leaveGo").onclick = () => { leaveWarning = false; go(); };
  }
  $("#leaveCancel").onclick = () => ($("#leaveModal").hidden = true);
  $("#btnLeave").onclick = () => askLeave(() => (location.href = "/"));
  // Catch in-site links (logo, menu) so the warning shows before leaving.
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a || a.target === "_blank" || !a.href.startsWith(location.origin)) return;
    if (!lastStaff() || stopped || !leaveWarning) return;
    e.preventDefault();
    askLeave(() => (location.href = a.href));
  }, true);

  function renderNeon() {
    renderImages();
    const show = roomType !== "temp" && canManage();
    $("#neonSettings").hidden = !show;
    if (!show) return;
    const box = $("#roomNeon");
    if (!box.children.length) {
      const off = document.createElement("button"); off.type = "button"; off.className = "swatch none"; off.dataset.c = ""; off.title = "No neon"; off.textContent = "off";
      off.onclick = () => send({ type: "set_accent", accent: "" });
      box.append(off);
      $("#neonGlow").addEventListener("input", (e) => { $("#neonGlowVal").textContent = e.target.value + "%"; setNeon(document.body, roomAccent, +e.target.value); });
      $("#neonGlow").addEventListener("change", (e) => send({ type: "set_accent", glow: +e.target.value }));
      for (const c of NEON) {
        const b = document.createElement("button"); b.type = "button"; b.className = "swatch neon"; b.dataset.c = c; b.style.background = c; b.style.setProperty("--sw", c); b.title = c;
        b.onclick = () => send({ type: "set_accent", accent: c });
        box.append(b);
      }
    }
    box.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("on", x.dataset.c === roomAccent));
    if (document.activeElement !== $("#neonGlow")) { $("#neonGlow").value = roomGlow; $("#neonGlowVal").textContent = roomGlow + "%"; }
    $("#neonGlow").disabled = !roomAccent;
  }

  // Official room icon + background
  function showRoomImages() {
    const ic = $("#roomIcon");
    ic.hidden = !roomIconUrl; if (roomIconUrl) ic.src = roomIconUrl;
    if (roomBgUrl) {
      document.querySelector(".bg-photo").style.background = `#0b0d10 url("${roomBgUrl}") center / cover no-repeat`;
      document.querySelector(".scene").style.opacity = 0.3;
      // Bright pictures get dimmed more so chat and buttons stay readable.
      const url = roomBgUrl, probe = new Image();
      probe.onload = () => {
        try {
          const c = document.createElement("canvas"); c.width = 32; c.height = 18;
          const g = c.getContext("2d"); g.drawImage(probe, 0, 0, 32, 18);
          const d = g.getImageData(0, 0, 32, 18).data; let sum = 0;
          for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          const lum = sum / (d.length / 4); // 0..255
          if (url === roomBgUrl) document.querySelector(".scene").style.opacity = Math.max(0.1, Math.min(0.3, 0.3 * 75 / Math.max(lum, 1)));
        } catch {}
      };
      probe.src = url;
    } else applyTheme();
  }
  function renderImages() {
    const show = roomType === "official" && canManage();
    $("#imgSettings").hidden = !show;
    if (!show) return;
    $("#iconPrev").style.backgroundImage = roomIconUrl ? `url("${roomIconUrl}")` : "";
    $("#bgPrev").style.backgroundImage = roomBgUrl ? `url("${roomBgUrl}")` : "";
    $("#iconRemove").disabled = !roomIconUrl; $("#bgRemove").disabled = !roomBgUrl;
  }
  async function uploadImage(kind, file) {
    $("#imgErr").textContent = "";
    try {
      const blob = file ? await shrinkImage(file, kind) : null;
      const r = await fetch(`/api/rooms/${code}/${kind}`, { method: file ? "POST" : "DELETE", headers: file ? { "Content-Type": "image/jpeg" } : {}, body: blob });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) $("#imgErr").textContent = j.error || "Upload failed.";
    } catch (e) { $("#imgErr").textContent = e.message || "That image couldn't be used."; }
  }
  $("#iconFile").onchange = (e) => { if (e.target.files[0]) uploadImage("icon", e.target.files[0]); e.target.value = ""; };
  $("#bgFile").onchange = (e) => { if (e.target.files[0]) uploadImage("bg", e.target.files[0]); e.target.value = ""; };
  $("#iconRemove").onclick = () => uploadImage("icon", null);
  $("#bgRemove").onclick = () => uploadImage("bg", null);

  // Edit room box (name, neon colour, brightness)
  $("#btnEdit").onclick = () => { $("#editModal").hidden = false; renderNeon(); $("#roomNameInput").value = roomName; };
  const closeEdit = () => { if (document.activeElement === $("#roomNameInput")) $("#roomNameInput").blur(); $("#editModal").hidden = true; };
  $("#editDone").onclick = closeEdit;
  $("#editModal").addEventListener("click", (e) => { if (e.target.id === "editModal") closeEdit(); });

  let savedName = null;
  function renderRoomName() {
    renderNeon();
    $("#btnEdit").hidden = !canManage();
    if (canManage() && new URLSearchParams(location.search).get("edit") === "1") {
      history.replaceState(null, "", location.pathname);
      $("#btnEdit").click();
    }
    if (roomName && roomName !== savedName) {
      savedName = roomName;
      fetch("/api/me/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seen: code, name: roomName }) }).catch(() => {});
    }
    const wn = $("#wardenNotice");
    wn.hidden = !lastStaff();
    if (!wn.hidden) wn.textContent = isTop() ? "You're the warden. This room closes 5 minutes after you and all mods leave." : "You're the last mod here. This room closes 5 minutes after you leave.";
    if (pendingName && isTop() && !roomName) { send({ type: "rename_room", name: pendingName }); pendingName = null; history.replaceState(null, "", location.pathname); }
    const note = $("#roomTypeNote");
    note.textContent = roomType === "temp" ? "Everyday room" : roomType === "official" ? "Official room" : "Permanent room";
    note.title = roomType === "temp" ? "Closes 5 minutes after the warden and mods leave" : roomType === "official" ? "One of the site's official rooms" : "Stays open until its warden deletes it";
    note.className = "room-type " + roomType;
    $("#roomCode").textContent = roomName || "Unnamed room";
    document.title = `${roomName || code} · Phils Orphanage Video Sync`;
    const input = $("#roomNameInput");
    if (document.activeElement !== input) input.value = roomName;
    input.disabled = !canManage();
    input.placeholder = isTop() ? "Give this room a name" : "Only the warden can rename the room";
  }
  $("#roomNameInput").addEventListener("change", (e) => send({ type: "rename_room", name: e.target.value }));
  $("#roomNameInput").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });

  function canModerate(u) {
    if (!myId || u.id === myId || u.id === hostId) return false;
    if (isTop()) return true;
    return myRole() === "mod" && u.role !== "mod";
  }

  const userMenu = $("#userMenu");
  document.addEventListener("click", (e) => { if (!userMenu.contains(e.target)) userMenu.hidden = true; });
  function openUserMenu(u, anchor) {
    userMenu.innerHTML = "";
    const head = document.createElement("div"); head.className = "um-head"; head.textContent = u.name;
    userMenu.append(head);
    const item = (label, fn, danger) => {
      const b = document.createElement("button"); b.textContent = label; if (danger) b.className = "danger";
      b.onclick = () => { userMenu.hidden = true; fn(); };
      userMenu.append(b);
    };
    if (isTop()) {
      if (u.role === "mod") item("Remove moderator", () => send({ type: "mod", id: u.id, on: false }));
      else item("Make moderator", () => send({ type: "mod", id: u.id, on: true }));
      item("Make warden (host)", () => send({ type: "make_host", id: u.id }));
    }
    item("Remove from room", () => send({ type: "kick", id: u.id }), true);
    item("Ban from room", async () => { if (await askBox("Ban from room?", `Ban ${u.name} from this room? They won't be able to come back until someone unbans them.`, "Ban")) send({ type: "ban", id: u.id }); }, true);
    const r = anchor.getBoundingClientRect();
    userMenu.hidden = false;
    userMenu.style.top = Math.min(window.innerHeight - userMenu.offsetHeight - 8, r.bottom + 4) + "px";
    userMenu.style.left = Math.max(8, r.right - userMenu.offsetWidth) + "px";
  }

  function showRemoved(text, canRejoin) {
    try { current && current.pause(); } catch {}
    $("#removedText").textContent = text;
    $("#removedRejoin").hidden = !canRejoin;
    $("#removed").hidden = false;
  }
  $("#removedRejoin").onclick = () => location.reload();

  // Chat stays pinned to the newest message unless YOU scroll up to read older ones.
  // Only real scrolling by the person (finger, wheel, scrollbar, keys) can unpin it - layout changes and
  // bursts of messages arriving never do.
  let chatStick = true, chatUserAt = -1e9;
  const chatLogEl = $("#chatLog");
  const chatDown = document.createElement("button");
  chatDown.type = "button"; chatDown.className = "chat-down"; chatDown.hidden = true; chatDown.title = "Back to the newest messages";
  chatDown.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 16.5 5 9.5l1.4-1.4 5.6 5.6 5.6-5.6L19 9.5z"/></svg>';
  chatLogEl.parentElement.style.position = "relative";
  chatLogEl.insertAdjacentElement("afterend", chatDown);
  const placeChatDown = () => {
    const pane = chatLogEl.parentElement.getBoundingClientRect(), log = chatLogEl.getBoundingClientRect();
    chatDown.style.bottom = Math.max(8, pane.bottom - log.bottom + 10) + "px";
  };
  const setStick = (on) => { chatStick = on; chatDown.hidden = on; if (!on) placeChatDown(); };
  const chatToBottom = () => { if (chatStick) chatLogEl.scrollTop = chatLogEl.scrollHeight; };
  chatDown.onclick = () => { setStick(true); chatLogEl.scrollTo({ top: chatLogEl.scrollHeight, behavior: "smooth" }); };
  const userScrolling = () => { chatUserAt = performance.now(); };
  for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) chatLogEl.addEventListener(ev, userScrolling, { passive: true });
  chatLogEl.addEventListener("scroll", () => {
    if (chatLogEl.clientHeight === 0) return; // hidden tab
    const atBottom = chatLogEl.scrollHeight - chatLogEl.scrollTop - chatLogEl.clientHeight < 40;
    if (atBottom) setStick(true);
    else if (performance.now() - chatUserAt < 1500) setStick(false);
    else chatToBottom(); // not the person scrolling: stay pinned
  }, { passive: true });
  // The box changes size while the page settles, when switching tabs or turning the phone: stay at the bottom.
  new ResizeObserver(() => chatToBottom()).observe(chatLogEl);
  window.addEventListener("load", () => setTimeout(chatToBottom, 50));
  function addChat(m) {
    const log = chatLogEl;
    const atBottom = chatStick;
    const li = document.createElement("li");
    if (m.system) {
      li.className = "sys"; li.textContent = m.text;
    } else {
      const who = document.createElement("span"); who.className = "who"; who.style.color = m.color; who.textContent = m.from;
      const txt = document.createElement("span"); txt.textContent = m.text;
      li.title = new Date(m.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      li.append(who, txt);
    }
    log.appendChild(li);
    while (log.children.length > 200) log.firstChild.remove();
    if (atBottom) { log.scrollTop = log.scrollHeight; requestAnimationFrame(chatToBottom); }
  }

  let toastTimer;
  function toast(text) {
    const t = $("#toast");
    t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3000);
  }

  function parseYouTube(input) {
    const s = input.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    try {
      const u = new URL(s.startsWith("http") ? s : "https://" + s);
      const host = u.hostname.replace(/^www\.|^m\.|^music\./, "");
      if (host === "youtu.be") return u.pathname.slice(1, 12);
      if (host === "youtube.com" || host === "youtube-nocookie.com") {
        if (u.searchParams.get("v")) return u.searchParams.get("v").slice(0, 11);
        const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
        if (m) return m[1];
      }
    } catch {}
    return null;
  }

  // ---- wire up controls ----
  // A YouTube link, or any other http(s) link treated as a direct media file.
  function parseMedia(input) {
    const id = parseYouTube(input);
    if (id) return { kind: "youtube", videoId: id };
    const s = input.trim();
    let u;
    try { u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s); } catch { return null; }
    const host = u.hostname.replace(/^(www|m)\./, "");
    if (host === "vimeo.com" || host === "player.vimeo.com") {
      const m = u.pathname.match(/(\d{5,})(?:\/([0-9a-f]{6,}))?/);
      const h = u.searchParams.get("h");
      if (m) return { kind: "vimeo", ref: `https://vimeo.com/${m[1]}${m[2] ? "/" + m[2] : h ? "/" + h : ""}` };
    }
    if (host === "soundcloud.com" && u.pathname.split("/").filter(Boolean).length >= 2) return { kind: "soundcloud", ref: `https://soundcloud.com${u.pathname.replace(/\/$/, "")}` };
    if (host === "twitch.tv") {
      const v = u.pathname.match(/^\/videos\/(\d+)/);
      if (v) return { kind: "twitch", ref: "video:" + v[1] };
      const c = u.pathname.match(/^\/([A-Za-z0-9_]{3,25})\/?$/);
      if (c) return { kind: "twitch", ref: "channel:" + c[1].toLowerCase() };
    }
    if (/^((mobile\.)?(x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com)$/.test(host)) {
      const m = u.pathname.match(/\/status(?:es)?\/(\d{5,25})(?:\/video\/(\d))?/);
      if (m) return { kind: "x", ref: m[1], n: m[2] ? +m[2] : 1 };
      if (/\/i\/broadcasts\//.test(u.pathname)) return { kind: "xlive" };
    }
    if (/^https?:\/\/\S+$/i.test(s)) return { kind: "file", url: s };
    return null;
  }
  // Temporary video-file links (e.g. YouTube's googlevideo.com addresses) stop working after a few hours
  // and often only work on the device that got them.
  function isTemporaryLink(url) {
    try {
      const u = new URL(url);
      if (/(^|\.)googlevideo\.com$/i.test(u.hostname)) return true;
      if (/(^|\.)(fbcdn\.net|cdninstagram\.com)$/i.test(u.hostname) && (u.searchParams.has("oe") || u.searchParams.has("_nc_ht"))) return true;
      const q = u.searchParams;
      return ["expire", "expires", "Expires", "X-Amz-Expires", "exp"].some((k) => q.has(k)) || q.has("Signature") || q.has("X-Amz-Signature");
    } catch { return false; }
  }
  async function addVideo(mode) {
    const media = parseMedia($("#urlInput").value);
    if (!media) return toast("Paste a YouTube, Vimeo, SoundCloud, Twitch or X link, or a direct link to a media file.");
    if (media.kind === "xlive") return toast("X live streams can't be synced, sorry. X videos in posts work.");
    if (media.kind === "file" && isTemporaryLink(media.url)) {
      const yt = /googlevideo\.com/i.test(media.url);
      const ok = await askBox(
        "This is a temporary link",
        yt
          ? "That's a YouTube video-file link. It stops working after a few hours and often only works on the device that copied it, so others may not be able to watch. Use the normal YouTube link instead: the address bar (youtube.com/watch?v=…) or the Share button under the video."
          : /fbcdn\.net|cdninstagram\.com/i.test(media.url)
            ? "That's a Facebook/Instagram video-file link. It stops working after a while and may only work for the person who copied it. If the video is also on YouTube, use the YouTube link instead."
            : "That link has an expiry time built in. It will probably stop working after a few hours, and others may not be able to play it.",
        "Add anyway"
      );
      if (!ok) return;
    }
    send({ type: mode, ...media });
    $("#urlInput").value = "";
    toast(mode === "load" ? "Playing now." : "Added to the playlist.");
  }
  $("#addForm").addEventListener("submit", (e) => { e.preventDefault(); addVideo("queue_add"); });
  // Drop-down with supported sites when the link box is focused
  const sources = $("#sources");
  $("#urlInput").addEventListener("focus", () => (sources.hidden = false));
  $("#urlInput").addEventListener("blur", () => setTimeout(() => (sources.hidden = true), 200));
  $("#urlInput").addEventListener("input", (e) => (sources.hidden = !!e.target.value));
  $("#playNow").onclick = () => addVideo("load");

  // Settings panel (name, colour, host lock)
  const settingsEl = $("#settings");
  $("#settingsBtn").onclick = (e) => { e.stopPropagation(); settingsEl.hidden = !settingsEl.hidden; };
  document.addEventListener("click", (e) => { if (!settingsEl.hidden && !settingsEl.contains(e.target)) settingsEl.hidden = true; });
  $("#nameInput").value = name;
  const sendProfile = async () => {
    const p = await saveProfile({ name, color });
    send({ type: "profile", name: p.name, color: p.color });
  };
  $("#nameInput").addEventListener("change", (e) => {
    name = e.target.value.trim().slice(0, 24) || name;
    e.target.value = name;
    sendProfile();
  });
  // (Chat colour is changed on your profile → Settings, not here.)

  // Browsers block sound until the page has been clicked once.
  activated = !!(navigator.userActivation && navigator.userActivation.hasBeenActive);
  const onFirstClick = () => { activated = true; $("#unlock").hidden = true; applyState(true); document.removeEventListener("pointerdown", onFirstClick); };
  document.addEventListener("pointerdown", onFirstClick);
  $("#unlock").onclick = () => { activated = true; $("#unlock").hidden = true; applyState(true); };
  $("#unmuteBtn").onclick = (e) => {
    e.stopPropagation();
    if (!ytReadyFlag) return;
    ytAutoMuted = false; showUnmute(false);
    ytPlayer.unMute();
    if (state.playing) ytPlayer.playVideo();
    setTimeout(() => {
      // Still blocked? Go back to muted and point at YouTube's own speaker button.
      if (state.playing && current === YTP && ytPlayer.getPlayerState() !== YT.PlayerState.PLAYING) {
        ytAutoMuted = true; ytPlayAt = performance.now(); ytPlayer.mute(); ytPlayer.playVideo(); showUnmute(true);
        toast("Your phone blocked the sound. Tap the speaker icon inside the video instead.");
      }
    }, 900);
  };
  setInterval(() => {
    if (ytAutoMuted && ytReadyFlag && current === YTP && !ytPeek && ytPlayer.isMuted && !ytPlayer.isMuted()) { ytAutoMuted = false; showUnmute(false); }
  }, 700);
  function localPlaying() { if (!current || !current.ready()) return false; const st = current.status(); return st === "playing" || st === "buffering"; }
  $("#btnPlayPause").onclick = () => {
    if (!mediaKey(state)) return;
    dbg(`BUTTON ${$("#btnPlayPause").textContent} (room ${state.playing ? "playing" : "paused"}, here ${current ? current.status() : "-"})`);
    if (state.playing && current && !localPlaying() && !isLive(state)) {
      // The room is playing but this screen isn't (phone blocked it): just start it here.
      playTries = 0; activated = true; $("#unlock").hidden = true;
      applyState(true);
      setTimeout(() => { if (!localPlaying()) { $("#tapHint").hidden = false; if (current === YTP) $("#unlock").hidden = true; } }, 1500);
      return;
    }
    let cur = current && current.ready() ? current.time() : expected();
    // Pressing Play on a video that has finished starts it again from the beginning.
    if (!state.playing && current && current.ready() && current.status() === "ended") cur = 0;
    userAction(state.playing ? "pause" : "play", cur);
    applyState(true);
  };
  $("#btnNext").onclick = () => send({ type: "next" });
  $("#btnResync").onclick = () => applyState(true);

  // ---- Share screen ----
  // The person sharing sends their screen straight to each viewer (WebRTC). The room's server only
  // passes the set-up messages along. Viewers ask to watch; the sharer answers each one.
  const RTC_CFG = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }] };
  const canShareScreen = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !matchMedia("(pointer: coarse)").matches;
  const screenVid = $("#screenVid");
  let myCid = null, screenInfo = null, localStream = null;
  const sendPeers = new Map(); // sharer side: viewer cid -> RTCPeerConnection
  let viewPc = null, viewFrom = null, viewAskTimer = null, viewCands = [];

  function updateScreenBtn() {
    const b = $("#btnScreen");
    const mine = !!screenInfo && screenInfo.cid === myCid;
    if (mine) { b.hidden = false; b.textContent = "■ Stop sharing"; b.classList.add("on"); return; }
    b.classList.remove("on");
    if (screenInfo) { b.hidden = !canControl(); b.textContent = "■ Stop screen share"; return; }
    b.hidden = !(canShareScreen && canControl());
    b.textContent = "🖥 Share screen";
  }
  function onScreenState(sc) {
    screenInfo = sc;
    const mine = !!sc && sc.cid === myCid;
    $("#screenWrap").hidden = !sc;
    document.body.classList.toggle("screen-on", !!sc);
    if (!mine && localStream) stopLocal();
    if (!sc) { closeViewer(); screenVid.srcObject = null; $("#screenUnmute").hidden = true; }
    else if (mine) {
      $("#screenWho").textContent = "You're sharing your screen";
      $("#screenStatus").textContent = "";
      if (screenVid.srcObject !== localStream) { screenVid.srcObject = localStream; screenVid.muted = true; screenVid.play().catch(() => {}); }
    } else {
      $("#screenWho").textContent = `${sc.name} is sharing their screen`;
      if (viewFrom !== sc.cid) { closeViewer(); askToWatch(sc.cid); }
    }
    if (sc && current) { try { current.pause(); } catch {} }
    if (sc) $("#npTitle").textContent = mine ? "📺 You're sharing your screen" : `📺 ${sc.name}'s screen`;
    else renderNowPlaying();
    updateScreenBtn();
  }

  async function startShare() {
    if (localStream) return;
    try {
      localStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: true });
    } catch (e) { localStream = null; return; } // cancelled
    const vt = localStream.getVideoTracks()[0];
    if (vt) { try { vt.contentHint = "motion"; } catch {} vt.addEventListener("ended", () => stopShare()); }
    if (!localStream.getAudioTracks().length) toast("Sharing without sound. To include sound, share a browser tab and tick “Share tab audio”.");
    dbg("screen share started");
    send({ type: "screen_start" });
  }
  function stopShare() {
    if (screenInfo && screenInfo.cid === myCid) send({ type: "screen_stop" });
    stopLocal();
  }
  function stopLocal() {
    if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
    for (const pc of sendPeers.values()) { try { pc.close(); } catch {} }
    sendPeers.clear();
  }
  $("#btnScreen").onclick = () => {
    if (screenInfo && screenInfo.cid === myCid) return stopShare();
    if (screenInfo) return send({ type: "screen_stop" });
    startShare();
  };
  $("#screenFull").onclick = () => {
    const el = $("#screenWrap");
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else (el.requestFullscreen ? el.requestFullscreen() : screenVid.webkitEnterFullscreen ? screenVid.webkitEnterFullscreen() : null);
  };
  $("#screenUnmute").onclick = () => { screenVid.muted = false; screenVid.play().catch(() => {}); $("#screenUnmute").hidden = true; };

  // Viewer: ask the sharer for the picture, and keep asking until it arrives.
  function askToWatch(cid) {
    viewFrom = cid;
    $("#screenStatus").textContent = "connecting…";
    // Ask once. Only ask again if the sharer never answered, or the connection got stuck - asking again
    // throws away the connection being built, so never while one is still on its way.
    let askedAt = performance.now();
    const ask = () => { askedAt = performance.now(); send({ type: "rtc", to: cid, data: { want: true } }); };
    ask();
    clearInterval(viewAskTimer);
    viewAskTimer = setInterval(() => {
      if (viewFrom !== cid) return;
      const st = viewPc ? viewPc.connectionState : "none";
      if (st === "connected") return;
      if ((st === "none" && performance.now() - askedAt > 8000) || (st !== "none" && performance.now() - askedAt > 25000)) { dbg(`screen view: asking again (${st})`); ask(); }
    }, 2000);
  }
  function closeViewer() {
    clearInterval(viewAskTimer); viewAskTimer = null;
    if (viewPc) { try { viewPc.close(); } catch {} }
    viewPc = null; viewFrom = null; viewCands = [];
  }
  function playScreen() {
    screenVid.muted = false;
    screenVid.play().catch(() => { screenVid.muted = true; screenVid.play().catch(() => {}); $("#screenUnmute").hidden = false; });
  }

  async function onRtc(from, data) {
    if (!data) return;
    // --- I'm sharing: a viewer wants the picture, or answers my offer ---
    if (localStream && screenInfo && screenInfo.cid === myCid) {
      if (data.want) {
        const old = sendPeers.get(from);
        if (old) { try { old.close(); } catch {} }
        const pc = new RTCPeerConnection(RTC_CFG);
        sendPeers.set(from, pc);
        pc.onicecandidate = (e) => { if (e.candidate) send({ type: "rtc", to: from, data: { cand: e.candidate.toJSON() } }); };
        pc.onconnectionstatechange = () => {
          dbg(`screen -> viewer ${from}: ${pc.connectionState}`);
          if (["failed", "closed"].includes(pc.connectionState) && sendPeers.get(from) === pc) { sendPeers.delete(from); try { pc.close(); } catch {} }
        };
        for (const t of localStream.getTracks()) {
          const sender = pc.addTrack(t, localStream);
          if (t.kind === "video") {
            try { const prm = sender.getParameters(); prm.encodings = [{ ...(prm.encodings && prm.encodings[0]), maxBitrate: 4500000 }]; sender.setParameters(prm).catch(() => {}); } catch {}
          }
        }
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        send({ type: "rtc", to: from, data: { sdp: pc.localDescription.toJSON() } });
      } else if (data.sdp && data.sdp.type === "answer") {
        const pc = sendPeers.get(from);
        if (pc && pc.signalingState === "have-local-offer") await pc.setRemoteDescription(data.sdp).catch((e) => dbg("answer failed " + e.name));
      } else if (data.cand) {
        const pc = sendPeers.get(from);
        if (pc) pc.addIceCandidate(data.cand).catch(() => {});
      }
      return;
    }
    // --- I'm watching ---
    if (!screenInfo || from !== screenInfo.cid) return;
    if (data.sdp && data.sdp.type === "offer") {
      if (viewPc) { try { viewPc.close(); } catch {} }
      const pc = new RTCPeerConnection(RTC_CFG);
      viewPc = pc; viewFrom = from;
      pc.onicecandidate = (e) => { if (e.candidate) send({ type: "rtc", to: from, data: { cand: e.candidate.toJSON() } }); };
      pc.ontrack = (e) => {
        if (screenVid.srcObject !== e.streams[0]) { screenVid.srcObject = e.streams[0]; playScreen(); }
      };
      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        dbg(`screen view: ${st}`);
        if (viewPc !== pc) return;
        $("#screenStatus").textContent = st === "connected" ? "" : st === "failed" ? "couldn't connect, retrying…" : "connecting…";
        if (st === "failed") { try { pc.close(); } catch {} viewPc = null; setTimeout(() => { if (screenInfo && screenInfo.cid === from && !viewPc) send({ type: "rtc", to: from, data: { want: true } }); }, 1500); }
      };
      await pc.setRemoteDescription(data.sdp);
      for (const c of viewCands.splice(0)) pc.addIceCandidate(c).catch(() => {});
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      send({ type: "rtc", to: from, data: { sdp: pc.localDescription.toJSON() } });
    } else if (data.cand) {
      if (viewPc && viewPc.remoteDescription) viewPc.addIceCandidate(data.cand).catch(() => {});
      else viewCands.push(data.cand);
    }
  }
  // Fullscreen for every kind of player (the built-in controls of direct links hide while playing).
  // Fullscreen for direct links (their built-in controls hide while playing). YouTube, Vimeo and Twitch
  // have their own fullscreen button, so ours is hidden for those. The video itself goes fullscreen so
  // its normal play bar and exit button keep working.
  const inFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  $("#btnFull").onclick = async () => {
    try {
      if (inFullscreen()) { await (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen()); return; }
      const el = current === FILEP ? fileEl : document.querySelector(".player-frame");
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      else if (el.webkitEnterFullscreen) el.webkitEnterFullscreen(); // older iPhones: the video itself only
      else toast("This browser doesn't allow fullscreen here.");
    } catch { toast("This browser doesn't allow fullscreen here."); }
  };
  $("#btnPip").onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await fileEl.requestPictureInPicture();
    } catch { toast("Picture-in-picture isn't available for this video."); }
  };
  $("#btnLoopVideo").onclick = () => send({ type: "loop", video: !settings.loopVideo });
  $("#btnLoopPlaylist").onclick = () => send({ type: "loop", playlist: !settings.loopPlaylist });
  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#chatInput").value.trim();
    if (!text) return;
    send({ type: "chat", text });
    $("#chatInput").value = "";
  });
  $("#openPlayback").addEventListener("change", (e) => send({ type: "settings", openPlayback: e.target.checked }));
  $("#closeRoom").onclick = () => {
    const msg = roomType === "temp" ? "Close this room for everyone? Everyone in it will be removed." : "Delete this permanent room? Everyone is removed and its playlist is wiped for good.";
    askBox(roomType === "temp" ? "Close room?" : "Delete room?", msg, roomType === "temp" ? "Close room" : "Delete room").then((ok) => ok && send({ type: "close_room" }));
  };
  // ---- Invite / share ----
  const sharePop = $("#sharePop");
  const link = `${location.origin}/r/${code}`;
  const openShare = (e) => {
    e.stopPropagation();
    $("#shareLink").value = link;
    $("#shareRoomName").textContent = roomName ? `“${roomName}”` : `room ${code}`;
    $("#shareNative").hidden = !navigator.share;
    sharePop.hidden = !sharePop.hidden;
    if (!sharePop.hidden) $("#shareLink").select();
  };
  $("#copyLink").onclick = openShare;
  $("#emptyInvite").onclick = openShare;
  // While the pop-up is open, an invisible cover sits over the whole page (video included).
  // A tap or click anywhere outside the pop-up only closes it - nothing underneath gets pressed.
  const shield = document.createElement("div"); shield.className = "share-shield"; shield.hidden = true;
  document.body.appendChild(shield);
  let shieldTimer = null;
  new MutationObserver(() => {
    if (!sharePop.hidden) { clearTimeout(shieldTimer); shield.hidden = false; }
    else if (!shieldTimer) shield.hidden = true;
  }).observe(sharePop, { attributes: true, attributeFilter: ["hidden"] });
  const closeShare = () => { sharePop.hidden = true; };
  const closeFromCover = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (sharePop.hidden) return;
    // Keep the cover up a moment so the phone's follow-up click lands on it, not on what's underneath.
    clearTimeout(shieldTimer);
    shieldTimer = setTimeout(() => { shieldTimer = null; if (sharePop.hidden) shield.hidden = true; }, 350);
    sharePop.hidden = true;
  };
  shield.addEventListener("pointerup", closeFromCover);
  shield.addEventListener("touchend", closeFromCover, { passive: false });
  shield.addEventListener("click", closeFromCover);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sharePop.hidden) closeShare(); });
  $("#shareLink").addEventListener("focus", (e) => e.target.select());
  $("#shareCopy").onclick = async () => {
    try { await navigator.clipboard.writeText(link); }
    catch { $("#shareLink").select(); document.execCommand("copy"); }
    $("#shareCopy").textContent = "Copied!";
    setTimeout(() => ($("#shareCopy").textContent = "Copy"), 1500);
  };
  $("#shareNative").onclick = () => {
    // Put the link inside the text: some apps ignore a separate url field.
    navigator.share({ title: roomName || "Phils Orphanage Video Sync", text: `Come watch with me${roomName ? ` in "${roomName}"` : ""}: ${link}` }).catch(() => {});
  };
  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
      document.querySelectorAll(".pane").forEach((b) => (b.hidden = b.dataset.body !== t.dataset.tab));
    })
  );

  connect();
}
