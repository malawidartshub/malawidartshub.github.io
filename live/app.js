// MDH Live — Malawi Darts Hub live streaming app
(() => {
  const CFG = window.MDH_CONFIG || {};
  const $ = s => document.querySelector(s);
  const esc = MDHScore.esc;
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  };
  const PEER_PREFIX = "mdhlive-";
  // Running inside the MDH Live Android app (native camera + direct RTMP to platforms)
  const NATIVE = !!window.MDHNative;
  if (NATIVE) document.documentElement.classList.add("native");
  const openExt = url => (NATIVE ? MDHNative.openExternal(url) : window.open(url, "_blank"));

  // ---------- Facebook login (token comes back from fb-callback.html) ----------
  const FB = {
    graph: "https://graph.facebook.com/" + (CFG.fbGraph || "v26.0"),
    enabled: !!CFG.fbAppId,
    loginUrl() {
      const redirect = location.origin + location.pathname.replace(/[^/]*$/, "") + "fb-callback.html";
      const q = new URLSearchParams({ client_id: CFG.fbAppId, redirect_uri: redirect, response_type: "token", state: NATIVE ? "android" : "web" });
      if (CFG.fbConfigId) q.set("config_id", CFG.fbConfigId);
      else q.set("scope", "pages_show_list,pages_read_engagement,pages_manage_posts,publish_video");
      return "https://www.facebook.com/" + (CFG.fbGraph || "v26.0") + "/dialog/oauth?" + q;
    },
    user() { const u = LS.get("mdh_fb_user"); return u && u.exp > Date.now() + 60000 ? u : null; },
    async call(path, params = {}, method = "GET") {
      const q = new URLSearchParams(params);
      const r = await fetch(`${this.graph}/${path}${method === "GET" ? "?" + q : ""}`, method === "GET" ? {} : { method, body: q });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error?.error_user_msg || j.error?.message || "Facebook error " + r.status);
      return j;
    },
    async pages() {
      const u = this.user(); if (!u) throw new Error("Facebook login expired — connect again.");
      const j = await this.call("me/accounts", { fields: "id,name,access_token", limit: 100, access_token: u.token });
      return j.data || [];
    }
  };
  {
    const qp = new URLSearchParams(location.search);
    if (qp.get("fbtoken")) {
      LS.set("mdh_fb_user", { token: qp.get("fbtoken"), exp: Date.now() + (+qp.get("fbexp") || 3600) * 1000 });
      qp.delete("fbtoken"); qp.delete("fbexp");
      history.replaceState(null, "", location.pathname + (qp.toString() ? "?" + qp : ""));
      setTimeout(() => alert("Facebook connected ✓ — open Studio → ⚙ → Facebook to choose your Page."), 400);
    }
  }
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");

  // ---------- device identity ----------
  let deviceId = LS.get("mdh_device_id");
  if (!deviceId) { deviceId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()); LS.set("mdh_device_id", deviceId); }
  const devName = () => ($("#devName").value.trim() || LS.get("mdh_dev_name", "") || "Phone " + deviceId.slice(0, 4));
  $("#devName").value = LS.get("mdh_dev_name", "");
  $("#devName").addEventListener("change", e => LS.set("mdh_dev_name", e.target.value.trim()));
  const deviceInfo = () => {
    const ua = navigator.userAgent;
    const m = ua.match(/\(([^)]+)\)/);
    return { ua, model: m ? m[1].split(";").slice(-1)[0].replace(/Build.*/, "").trim() : "unknown", screen: `${screen.width}x${screen.height}` };
  };

  // ---------- owner log (Supabase, optional) ----------
  let sb = null;
  if (CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase) {
    try { sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: false } }); } catch {}
  }
  let currentRole = "home", currentRoom = "", isLive = false;
  async function ping(event, detail) {
    if (!sb) return { blocked: false, enabled: true };
    try {
      const { data, error } = await sb.rpc("mdh_ping", {
        p_device: deviceId, p_name: devName(), p_role: currentRole, p_room: currentRoom,
        p_ua: navigator.userAgent, p_live: isLive, p_event: event || null, p_detail: detail || null
      });
      if (error) throw error;
      return data || { blocked: false, enabled: true };
    } catch (e) { console.warn("ping", e); return { blocked: false, enabled: true }; }
  }
  async function guard(event, detail) {
    const r = await ping(event, detail);
    if (r && (r.blocked || r.enabled === false)) {
      document.body.innerHTML = `<div style="padding:40px;text-align:center"><img src="${CFG.logo}" style="width:70%"><h2>Access paused</h2><p style="color:#999">${esc(r.message || "This phone has been disabled by Malawi Darts Hub. Contact Malawi Darts Hub.")}</p></div>`;
      throw new Error("blocked");
    }
  }
  setInterval(() => { if (currentRole !== "home") ping("heartbeat"); }, 120000);

  // ---------- helpers ----------
  const show = id => { document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === id)); };
  let wakeLock = null;
  async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {} }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && currentRole !== "home") keepAwake(); });
  // ICE servers for camera video. TURN (relay) lets phones on different networks / mobile data reach each other.
  let iceCache = null;
  async function getIce() {
    if (iceCache && Date.now() - iceCache.at < 3600000) return iceCache.list;
    let list = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun.cloudflare.com:3478" }, ...(CFG.extraIce || [])];
    if (CFG.turnCredentialsUrl) {
      try { const r = await fetch(CFG.turnCredentialsUrl); if (r.ok) list = list.concat(await r.json()); } catch (e) { console.warn("turn", e); }
    }
    iceCache = { at: Date.now(), list };
    return list;
  }
  const peerOpts = ice => Object.assign({ debug: 1, config: { iceServers: ice } }, CFG.peerServer || {});
  // Room channel (Supabase Realtime): presence, scores, kicks. Works through any network.
  function roomChannel(code) {
    return sb.channel("mdh-room-" + code, { config: { broadcast: { self: false }, presence: { key: deviceId } } });
  }
  async function getCam(facing, wantAudio) {
    const video = { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    try { return await navigator.mediaDevices.getUserMedia({ video, audio: wantAudio }); }
    catch (e) { if (wantAudio) return navigator.mediaDevices.getUserMedia({ video, audio: false }); throw e; }
  }
  function dialog(html, onClose) {
    const dlg = $("#dlg"), body = $("#dlgBody");
    body.innerHTML = html; dlg.returnValue = ""; dlg.showModal();
    dlg.onclose = () => onClose && onClose(dlg.returnValue, Object.fromEntries(new FormData(body)));
    return body;
  }
  const logo = new Image(); logo.src = CFG.logo || "logo.png";

  // ---------- install prompt ----------
  let deferredInstall = null;
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferredInstall = e; $("#btnInstall").hidden = false; });
  $("#btnInstall").onclick = async () => { if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; $("#btnInstall").hidden = true; } };
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

  // ---------- routing ----------
  const params = new URLSearchParams(location.search);
  if (params.get("join")) $("#joinCode").value = params.get("join").toUpperCase();
  $("#btnStudio").onclick = () => startStudio().catch(fail);
  $("#btnCamera").onclick = () => startCamera().catch(fail);
  $("#btnScorer").onclick = () => startScorer().catch(fail);
  function fail(e) { if (e?.message !== "blocked") alert("Problem: " + (e?.message || e)); console.error(e); }
  const joinCode = () => {
    const c = $("#joinCode").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(c)) throw new Error("Enter the 6-letter room code shown on the Studio phone.");
    return c;
  };
  guard("open").catch(() => {});
  if (params.get("role") === "camera" && params.get("join")) setTimeout(() => $("#btnCamera").focus(), 100);

  // =====================================================================
  // STUDIO
  // =====================================================================
  async function startStudio() {
    currentRole = "studio";
    await guard("studio_start");
    LS.set("mdh_dev_name", $("#devName").value.trim());
    show("studio"); keepAwake(); document.body.classList.add("studio-on");
    const cv = $("#cv"), ctx = cv.getContext("2d");
    const settings = Object.assign({ orient: "landscape", quality: "720", overlay: true, layout: "split", sbPos: "right", sbSize: "m", logoSize: "m", whip: "", whipLabel: "", whipToken: "" }, LS.get("mdh_studio_settings", {}));
    let code = LS.get("mdh_room_code") || newCode();
    let state = MDHScore.norm(LS.get("mdh_match_state") || MDHScore.newMatch());
    const sources = new Map(); // id -> {video, label, stream}
    const presence = new Map(); // deviceId -> {role, name, device, since}
    const calls = new Map();    // deviceId -> PeerJS media call
    let mainId = "local", secondId = null;   // what is on air
    const offAir = new Set();                // cameras switched off
    // Android app: "camera" = native camera + overlay (best quality); "frames" = this page's mixed picture is sent to the encoder
    let nativeMode = "camera", frameTimer = null;
    const msg = t => ($("#studioMsg").textContent = t);

    // local camera (in the Android app the camera belongs to the native encoder)
    let micTrack = null;
    if (NATIVE) {
      document.body.classList.add("native-studio"); document.documentElement.classList.add("native-studio");
      let overlayShown = false;
      window.MDHNativeStudio = e => {
        if (e.studio === "error") alert(e.message);
        if (e.studio === "overlay" && !overlayShown) { overlayShown = true; $("#studioMsg").textContent = "Scoreboard + logo attached to the stream ✓"; }
      };
      if (!MDHNative.startStudio(settings.orient !== "portrait", +settings.quality || 720)) alert("Could not open the camera. Allow Camera and Microphone for MDH Live in your phone settings.");
      mainId = "local";
      addEventListener("pagehide", () => { try { MDHNative.stopStudio(); } catch {} });
    } else {
      var webLocal = await getCam("environment", true);
      micTrack = webLocal.getAudioTracks()[0] || null;
    }

    function addSource(id, stream, label) {
      let src = sources.get(id);
      if (!src) {
        const v = document.createElement("video");
        v.muted = true; v.playsInline = true; v.autoplay = true;
        src = { video: v, label }; sources.set(id, src);
        // a new camera phone goes on air as the second picture automatically
        if (id !== "local" && !secondId && id !== mainId) secondId = id;
      }
      src.stream = stream; src.label = label; src.video.srcObject = stream; src.video.play().catch(() => {});
      renderChips(); updateNativeMode();
    }
    function removeSource(id) {
      const s = sources.get(id); if (!s || id === "local") return;
      s.video.srcObject = null; sources.delete(id); offAir.delete(id);
      if (mainId === id) mainId = "local";
      if (secondId === id) secondId = null;
      renderChips(); updateNativeMode();
    }
    const camIds = () => { const ids = [...sources.keys()]; if (NATIVE && !ids.includes("local")) ids.unshift("local"); return ids; };
    const labelOf = id => sources.get(id)?.label || (id === "local" ? "This phone" : "Camera");
    const onAirMain = () => (offAir.has(mainId) ? camIds().find(i => !offAir.has(i)) : mainId);
    const onAirSecond = () => (settings.layout !== "single" && secondId && secondId !== onAirMain() && !offAir.has(secondId) && (sources.has(secondId) || (secondId === "local" && nativeMode === "frames")) ? secondId : null);
    const LAYOUTS = { single: "▣ One camera", split: "◫ Side by side", pip: "⧉ Picture-in-picture" };
    function renderChips() {
      const el = $("#sources"); el.innerHTML = "";
      const lay = document.createElement("button");
      lay.className = "laybtn"; lay.textContent = LAYOUTS[settings.layout] || LAYOUTS.split;
      lay.onclick = () => {
        const k = Object.keys(LAYOUTS); settings.layout = k[(k.indexOf(settings.layout) + 1) % k.length];
        LS.set("mdh_studio_settings", settings); renderChips(); updateNativeMode();
        if (settings.layout !== "single" && camIds().length < 2) msg("Side by side needs a second camera: tap Invite and join from another phone as 📷 Camera.");
      };
      el.appendChild(lay);
      for (const id of camIds()) {
        const s = sources.get(id), off = offAir.has(id);
        const c = document.createElement("div");
        c.className = "chip" + (id === mainId ? " main" : "") + (id === secondId ? " pip" : "") + (off ? " off" : "");
        if (s) c.appendChild(s.video); else c.insertAdjacentHTML("beforeend", `<div class="nocam">📷</div>`);
        c.insertAdjacentHTML("beforeend", `<div>${esc(labelOf(id))}${id === mainId ? " · 1" : id === secondId ? " · 2" : ""}</div>
          <div class="acts"><button data-m title="First picture">1</button><button data-p title="Second picture">2</button><button data-o>${off ? "On" : "Off"}</button></div>`);
        if (id === "local") { const fb = document.createElement("button"); fb.textContent = "🔄"; c.querySelector(".acts").appendChild(fb); fb.onclick = () => (NATIVE && nativeMode === "camera" ? MDHNative.flipCamera() : flipLocal()); }
        c.querySelector("[data-m]").onclick = () => { if (secondId === id) secondId = mainId; mainId = id; offAir.delete(id); renderChips(); updateNativeMode(); };
        c.querySelector("[data-p]").onclick = () => {
          if (secondId === id) secondId = null;
          else { if (mainId === id) mainId = secondId || camIds().find(i => i !== id) || id; secondId = id; offAir.delete(id); if (settings.layout === "single") settings.layout = "split"; }
          renderChips(); updateNativeMode();
        };
        c.querySelector("[data-o]").onclick = () => { off ? offAir.delete(id) : offAir.add(id); renderChips(); updateNativeMode(); };
        el.appendChild(c);
      }
    }
    cv.onclick = () => { if (secondId) { [mainId, secondId] = [secondId, mainId]; renderChips(); updateNativeMode(); } };

    // ---------- Android: switch between native camera and mixed picture ----------
    async function updateNativeMode() {
      if (!NATIVE) return;
      const m = onAirMain(), second = settings.layout !== "single" && secondId && secondId !== m && !offAir.has(secondId) ? secondId : null;
      const needFrames = m !== "local" || !!second;
      if (needFrames && nativeMode === "camera") {
        nativeMode = "frames";
        document.body.classList.add("native-frames");
        if (!MDHNative.setFramesMode(true)) { nativeMode = "camera"; document.body.classList.remove("native-frames"); msg("Could not switch to multi-camera."); return; }
        if (m === "local" || second === "local") {
          try { await new Promise(r => setTimeout(r, 400)); const st = await getCam(localFacing, false); addSource("local", st, "This phone"); } catch (e) { msg("This phone's camera: " + e.message); }
        }
        clearInterval(frameTimer);
        frameTimer = setInterval(() => { try { MDHNative.pushFrame(cv.toDataURL("image/jpeg", 0.72)); } catch {} }, 1000 / 15);
      } else if (!needFrames && nativeMode === "frames") {
        clearInterval(frameTimer); frameTimer = null;
        const loc = sources.get("local");
        if (loc) { loc.stream?.getTracks().forEach(t => t.stop()); loc.video.srcObject = null; sources.delete("local"); }
        nativeMode = "camera";
        document.body.classList.remove("native-frames");
        await new Promise(r => setTimeout(r, 300));
        MDHNative.setFramesMode(false);
        lastOverlayKey = "";
        renderChips();
      }
    }
    if (NATIVE) setInterval(() => { if (nativeMode === "camera") lastOverlayKey = ""; }, 4000); // re-send scoreboard regularly
    renderChips();
    if (!NATIVE && webLocal) addSource("local", new MediaStream(webLocal.getVideoTracks()), "This phone");

    let localFacing = "environment";
    async function flipLocal() {
      localFacing = localFacing === "environment" ? "user" : "environment";
      try {
        const ns = await getCam(localFacing, false);
        sources.get("local")?.stream?.getVideoTracks().forEach(t => t.stop());
        addSource("local", ns, "This phone");
      } catch (e) { msg("Could not switch camera: " + e.message); }
    }
    // canvas size
    function sizeCanvas() {
      const q = settings.quality === "480" ? [854, 480] : [1280, 720];
      if (settings.orient === "portrait") { cv.width = q[1]; cv.height = q[0]; } else { cv.width = q[0]; cv.height = q[1]; }
    }
    sizeCanvas();

    // ---------- draw loop ----------
    function drawCover(v, x, y, w, h) {
      const vw = v.videoWidth, vh = v.videoHeight;
      if (!vw || !vh) { ctx.fillStyle = "#111"; ctx.fillRect(x, y, w, h); return false; }
      const s = Math.max(w / vw, h / vh), sw = w / s, sh = h / s;
      ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, y, w, h);
      return true;
    }
    function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
    const SB_K = { s: 0.72, m: 0.85, l: 1 }, LOGO_K = { s: 0.7, m: 1, l: 1.3 };
    function drawLogo(W, H, u) {
      if (!(logo.complete && logo.naturalWidth)) return 0;
      const lh = (W < H ? 0.1 : 0.16) * H * (LOGO_K[settings.logoSize] || 1), lw = lh * logo.naturalWidth / logo.naturalHeight;
      ctx.globalAlpha = 0.97; ctx.drawImage(logo, W - lw - 1.5 * u, 1.5 * u, lw, lh); ctx.globalAlpha = 1;
      return lh;
    }
    function drawScore(W, H, u0) {
      const s = MDHScore.norm(state), portrait = W < H;
      const u = u0 * (SB_K[settings.sbSize] || 0.85);
      const bw = portrait ? W - 4 * u0 : Math.min(W * 0.5, 52 * u);
      const rowH = 5.6 * u, headH = 3 * u, bh = headH + rowH * 2;
      const x = portrait || settings.sbPos === "left" ? 2 * u0 : W - bw - 2 * u0;
      const y = H - bh - 2 * u0;
      // header
      ctx.fillStyle = "#e4b021"; rr(x, y, bw, headH, [u, u, 0, 0]); ctx.fill();
      ctx.fillStyle = "#111"; ctx.font = `800 ${1.6 * u}px system-ui,Arial`; ctx.textBaseline = "middle";
      const right = `${s.game} · ${s.format === "firstto" ? "FT" : "BO"}${s.target}${s.mode === "pairs" ? " · PAIRS" : ""} · LEG ${s.leg}`;
      ctx.textAlign = "right"; ctx.fillText(right, x + bw - u, y + headH / 2); const rw = ctx.measureText(right).width; ctx.textAlign = "left";
      ctx.fillText(fit(s.title || "MALAWI DARTS HUB LIVE", bw - 3 * u - rw), x + u, y + headH / 2);
      // rows
      s.players.forEach((p, i) => {
        const ry = y + headH + i * rowH;
        ctx.fillStyle = i ? "#141414" : "#1d1d1d"; ctx.fillRect(x, ry, bw, rowH);
        const on = s.thrower === i && s.winner === null;
        ctx.fillStyle = on ? "#e4b021" : "#333"; ctx.fillRect(x, ry, 0.7 * u, rowH);
        ctx.fillStyle = "#fff"; ctx.font = `800 ${2.2 * u}px system-ui,Arial`;
        const legsW = 4.5 * u, remW = 9 * u, nameW = bw - legsW - remW - 3 * u;
        let nx = x + 1.6 * u;
        if (on) {
          ctx.font = `900 ${1.2 * u}px system-ui,Arial`; const tag = "▶ THROWING", tw = ctx.measureText(tag).width + 1.2 * u;
          ctx.fillStyle = "#e4b021"; rr(nx, ry + rowH * 0.38 - 1.1 * u, tw, 2.2 * u, 0.5 * u); ctx.fill();
          ctx.fillStyle = "#111"; ctx.fillText(tag, nx + 0.6 * u, ry + rowH * 0.38); nx += tw + 0.8 * u;
          ctx.font = `800 ${2.2 * u}px system-ui,Arial`; ctx.fillStyle = "#fff";
        }
        const mi = MDHScore.currentMember(s, i);
        const nameTxt = on && mi >= 0 ? `${p.members[mi]}  (${p.name})` : p.name;
        ctx.fillText(fit(nameTxt, nameW - (nx - x - 1.6 * u)), nx, ry + rowH * 0.38);
        ctx.font = `600 ${1.35 * u}px system-ui,Arial`; ctx.fillStyle = "#aaa";
        const co = on ? MDHScore.hint(s, p) : "";
        const pairTxt = p.members?.length && !on ? p.members.join(" & ") + "  ·  " : "";
        ctx.fillText(fit(`${pairTxt}Avg ${MDHScore.avg(p)}${p.last !== null ? "  ·  Last " + p.last : ""}${co ? "  ·  " + co : ""}`, nameW), x + 1.6 * u, ry + rowH * 0.75);
        // legs
        ctx.fillStyle = "#ce1126"; ctx.fillRect(x + bw - remW - legsW, ry, legsW, rowH);
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.font = `900 ${2.8 * u}px system-ui,Arial`;
        ctx.fillText(p.legs, x + bw - remW - legsW / 2, ry + rowH / 2);
        // remaining
        ctx.fillStyle = on ? "#e4b021" : "#000"; ctx.fillRect(x + bw - remW, ry, remW, rowH);
        ctx.fillStyle = on ? "#111" : "#fff"; ctx.font = `900 ${3.4 * u}px system-ui,Arial`;
        ctx.fillText(p.remaining, x + bw - remW / 2, ry + rowH / 2);
        ctx.textAlign = "left";
      });
      // flash
      if (s.flash && Date.now() - s.flash.at < 3500) {
        ctx.font = `900 ${4 * u}px system-ui,Arial`; ctx.textAlign = "center";
        const t = s.flash.text, tw = Math.min(ctx.measureText(t).width + 4 * u, W - 2 * u);
        ctx.fillStyle = "#000c"; rr(W / 2 - tw / 2, H * 0.38, tw, 7 * u, u); ctx.fill();
        ctx.fillStyle = "#e4b021"; ctx.fillText(fit(t, tw - 2 * u), W / 2, H * 0.38 + 3.5 * u);
        ctx.textAlign = "left";
      }
    }
    function fit(t, w) { t = String(t); if (ctx.measureText(t).width <= w) return t; while (t.length > 1 && ctx.measureText(t + "…").width > w) t = t.slice(0, -1); return t + "…"; }
    let lastOverlayKey = "";
    function drawNativeOverlay() {
      const W = cv.width, H = cv.height, u = Math.min(W, H) / 54;
      const s = state, flashOn = s.flash && Date.now() - s.flash.at < 3500;
      const ad = currentAd();
      const key = JSON.stringify([s.players, s.thrower, s.leg, s.turn, s.title, s.winner, s.game, s.target, s.format, s.mode, s.doubleOut, flashOn ? s.flash.text : "", settings.overlay, settings.sbPos, settings.sbSize, settings.logoSize, W, H, logo.complete, ad ? ad.id + ad.mode : ""]);
      if (key === lastOverlayKey) return;
      lastOverlayKey = key;
      ctx.clearRect(0, 0, W, H);
      if (ad && ad.mode === "full") drawAd(ad, W, H, u);
      else { if (settings.overlay) drawScore(W, H, u); if (ad) drawAd(ad, W, H, u); }
      drawLogo(W, H, u);
      try { MDHNative.setOverlay(cv.toDataURL("image/png")); } catch (e) { console.warn(e); }
    }
    function drawTile(id, x, y, w, h, u) {
      const src = sources.get(id);
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      if (!src || !drawCover(src.video, x, y, w, h)) {
        ctx.fillStyle = "#111"; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = "#888"; ctx.font = `700 ${2.2 * u}px system-ui`; ctx.textAlign = "center";
        ctx.fillText("Waiting for camera…", x + w / 2, y + h / 2); ctx.textAlign = "left";
      }
      ctx.restore();
    }
    function draw() {
      if (NATIVE && nativeMode === "camera") return drawNativeOverlay();
      const W = cv.width, H = cv.height, u = Math.min(W, H) / 54;
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
      const m = onAirMain(), second = onAirSecond();
      if (!m) {
        ctx.fillStyle = "#888"; ctx.font = `700 ${2.4 * u}px system-ui`; ctx.textAlign = "center";
        ctx.fillText("All cameras are off", W / 2, H / 2); ctx.textAlign = "left";
      } else if (second && settings.layout === "split") {
        // side by side (landscape) or stacked (portrait); each picture is cropped to fill its half
        const g = Math.max(2, Math.round(0.25 * u));
        if (W >= H) { const hw = (W - g) / 2; drawTile(m, 0, 0, hw, H, u); drawTile(second, hw + g, 0, hw, H, u); }
        else { const hh = (H - g) / 2; drawTile(m, 0, 0, W, hh, u); drawTile(second, 0, hh + g, W, hh, u); }
        ctx.fillStyle = "#e4b021"; if (W >= H) ctx.fillRect((W - g) / 2, 0, g, H); else ctx.fillRect(0, (H - g) / 2, W, g);
      } else {
        drawTile(m, 0, 0, W, H, u);
        if (second) {
          const pw = (W < H ? 0.42 : 0.28) * W, ph = pw * 9 / 16, px = W - pw - 2 * u, py = W < H ? H * 0.16 : H * 0.27;
          ctx.save(); rr(px, py, pw, ph, u); ctx.clip(); drawTile(second, px, py, pw, ph, u); ctx.restore();
          ctx.strokeStyle = "#e4b021"; ctx.lineWidth = 0.35 * u; rr(px, py, pw, ph, u); ctx.stroke();
        }
      }
      const ad = currentAd();
      if (ad && ad.mode === "full") drawAd(ad, W, H, u);
      else { if (settings.overlay) drawScore(W, H, u); if (ad) drawAd(ad, W, H, u); }
      // MDH logo — always on, top-right (not configurable off)
      if (!drawLogo(W, H, u)) { ctx.fillStyle = "#e4b021"; ctx.font = `900 ${2 * u}px system-ui`; ctx.textAlign = "right"; ctx.fillText("MALAWI DARTS HUB", W - 1.5 * u, 3 * u); ctx.textAlign = "left"; }
    }
    // ---------- sponsor / advert spots ----------
    const ads = [];            // {id, name, type, el}
    let adShow = null;         // {ad, mode, until}
    let adCursor = 0, lastAdEnd = Date.now();
    const adOpts = Object.assign({ dur: 10, mode: "banner", every: 0 }, LS.get("mdh_ad_opts", {}));
    function currentAd() {
      if (!adShow) return null;
      const a = adShow.ad, vidDone = a.type === "video" && a.el.ended;
      if (Date.now() > adShow.until || vidDone) { if (a.type === "video") a.el.pause(); adShow = null; lastAdEnd = Date.now(); adBtn(); msg("Advert finished — back to the match."); return null; }
      return { ...a, mode: adShow.mode };
    }
    const videoAdsOk = () => !(NATIVE && nativeMode === "camera");
    function adBtn() { $("#btnAds").textContent = adShow ? "⏹ Stop ad" : "📢 Ads"; $("#btnAds").classList.toggle("red", !!adShow); }
    function showAd(i) {
      if (!ads.length) return msg("Add a sponsor picture or video first (📢 Ads).");
      let idx = (i ?? adCursor) % ads.length;
      // with one camera in the Android app only pictures can go on air (videos need the two-camera mode)
      if (ads[idx].type === "video" && !videoAdsOk()) {
        if (i != null) return msg("Video adverts need two cameras on air in the Android app — use a picture, or the web version.");
        const pic = ads.findIndex((a, k) => a.type === "image" && k >= idx) ?? -1;
        idx = pic >= 0 ? pic : ads.findIndex(a => a.type === "image");
        if (idx < 0) return;
      }
      const a = ads[idx]; adCursor = (idx + 1) % ads.length;
      if (a.type === "video") { a.el.currentTime = 0; a.el.muted = true; a.el.play().catch(() => {}); }
      if (adShow?.ad.type === "video" && adShow.ad !== a) adShow.ad.el.pause();
      adShow = { ad: a, mode: adOpts.mode, until: Date.now() + Math.max(2, +adOpts.dur || 10) * 1000 };
      adBtn(); msg(`Advert on air: ${a.name} (${adOpts.mode === "full" ? "full screen" : "banner"}, ${adOpts.dur}s) — scoring carries on.`);
    }
    function stopAd() { if (adShow?.ad.type === "video") adShow.ad.el.pause(); adShow = null; lastAdEnd = Date.now(); adBtn(); msg("Advert stopped — back to the match."); }
    setInterval(() => { if (!adShow && +adOpts.every > 0 && ads.length && Date.now() - lastAdEnd > adOpts.every * 60000) showAd(); }, 1000);
    function drawAd(a, W, H, u) {
      const el = a.el, iw = el.videoWidth || el.naturalWidth, ih = el.videoHeight || el.naturalHeight;
      if (!iw || !ih) return;
      let x, y, w, h;
      if (a.mode === "full") { x = 0; y = 0; w = W; h = H; ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); }
      else if (W >= H) { w = (settings.sbPos === "left" ? 0.4 : 0.44) * W; h = 0.2 * H; x = settings.sbPos === "left" ? W - w - 2 * u : 2 * u; y = H - h - 2 * u; }
      else { w = W - 4 * u - 0.22 * W; h = 0.09 * H; x = 2 * u; y = 1.5 * u; }
      if (a.mode !== "full") { ctx.fillStyle = "rgba(0,0,0,.75)"; rr(x, y, w, h, u); ctx.fill(); ctx.strokeStyle = "#e4b021"; ctx.lineWidth = 0.3 * u; rr(x, y, w, h, u); ctx.stroke(); }
      const sc = Math.min(w / iw, h / ih) * (a.mode === "full" ? 1 : 0.92), dw = iw * sc, dh = ih * sc;
      ctx.drawImage(el, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    }
    $("#btnAds").onclick = () => {
      if (adShow) return stopAd();   // one tap stops the advert on air
      const body = dialog(`<h3>📢 Sponsors & adverts</h3>
        <p class="note">Pick sponsor banners, posters or short videos from the gallery. They show on the stream for the time you set, then the match comes back.</p>
        <label class="fld">Add pictures / videos<input type="file" id="adFiles" accept="image/*,video/*" multiple></label>
        <div id="adList">${ads.map((a, i) => `<div class="dev"><div>${a.type === "video" ? "🎬" : "🖼"} ${esc(a.name)}</div><div style="display:flex;gap:6px"><button type="button" data-show="${i}" class="gold">Show</button><button type="button" data-del="${i}">✕</button></div></div>`).join("") || '<p class="note">No adverts yet.</p>'}</div>
        <div class="row2"><label class="fld">Show as<select name="mode"><option value="banner" ${adOpts.mode === "banner" ? "selected" : ""}>Banner (match stays on)</option><option value="full" ${adOpts.mode === "full" ? "selected" : ""}>Full screen</option></select></label>
        <label class="fld">Seconds on screen<input name="dur" type="number" min="2" max="300" value="${adOpts.dur}"></label></div>
        <label class="fld">Repeat automatically every (minutes, 0 = off)<input name="every" type="number" min="0" max="120" value="${adOpts.every}"></label>
        <p class="note">Adverts last until the app is closed. Videos play muted.</p>
        <div class="btns">${adShow ? '<button value="stop" class="red">Stop advert</button>' : ""}<button value="cancel">Close</button><button value="save" class="gold">Save</button></div>`, (rv, f) => {
        if (rv === "stop") return stopAd();
        if (rv !== "save" && !String(rv).startsWith("show")) return;
        Object.assign(adOpts, { mode: f.mode, dur: +f.dur || 10, every: +f.every || 0 }); LS.set("mdh_ad_opts", adOpts);
        if (String(rv).startsWith("show")) showAd(+String(rv).slice(4));
      });
      body.querySelector("#adFiles").onchange = e => {
        for (const file of e.target.files) {
          const url = URL.createObjectURL(file), isVid = file.type.startsWith("video");
          const el = isVid ? Object.assign(document.createElement("video"), { src: url, muted: true, playsInline: true }) : Object.assign(new Image(), { src: url });
          ads.push({ id: Math.random().toString(36).slice(2), name: file.name.slice(0, 40), type: isVid ? "video" : "image", el });
        }
        $("#dlg").close("cancel"); setTimeout(() => $("#btnAds").click(), 300);
      };
      body.querySelectorAll("[data-show]").forEach(b => b.onclick = () => $("#dlg").close("show" + b.dataset.show));
      body.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { const i = +b.dataset.del; if (adShow?.ad === ads[i]) stopAd(); ads.splice(i, 1); $("#dlg").close("cancel"); setTimeout(() => $("#btnAds").click(), 200); });
    };

    // ---------- zoom ----------
    const zoomEl = $("#zoom");
    function zoomTrack() { const loc = sources.get(mainId === "local" || secondId === "local" ? "local" : ""); return loc?.stream?.getVideoTracks()[0]; }
    function setupZoom() {
      let min = 1, max = 1;
      if (NATIVE && nativeMode === "camera") { try { [min, max] = MDHNative.zoomRange().split(",").map(Number); } catch {} }
      else { const caps = zoomTrack()?.getCapabilities?.(); if (caps?.zoom) { min = caps.zoom.min; max = caps.zoom.max; } }
      zoomEl.min = min; zoomEl.max = Math.max(min, Math.min(max, 10)); zoomEl.step = 0.1;
      zoomEl.closest(".zoomrow").hidden = !(max > min);
    }
    zoomEl.oninput = () => {
      const z = +zoomEl.value;
      $("#zoomVal").textContent = z.toFixed(1) + "×";
      if (NATIVE && nativeMode === "camera") MDHNative.setZoom(z);
      else zoomTrack()?.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
    };
    setTimeout(setupZoom, 1500); setInterval(setupZoom, 8000);

    // keep drawing even if requestAnimationFrame is throttled
    let lastDraw = 0;
    (function loop() { draw(); lastDraw = performance.now(); requestAnimationFrame(loop); })();
    setInterval(() => { if (performance.now() - lastDraw > 80) draw(); }, 40);
    document.addEventListener("visibilitychange", () => { if (document.hidden && isLive) navigator.vibrate?.(300); });

    // ---------- scoring ----------
    const broadcast = () => { rt?.send({ type: "broadcast", event: "state", payload: { state: { ...state, history: [] } } }); };
    function act(a) { state = MDHScore.apply(state, a); LS.set("mdh_match_state", state); scorerUI.render(); broadcast(); }
    $("#studioScorer").innerHTML = "<div></div>";
    const scorerUI = MDHScore.mountScorer($("#studioScorer").firstChild, () => state, act);
    scorerUI.render();
    if (state.players[0].name === "Player 1" && state.players[1].name === "Player 2") {
      $("#studioScorer").hidden = false;
      setTimeout(() => $('#studioScorer [data-a="setup"]').click(), 400);
    }
    $("#btnScorePanel").onclick = () => { $("#studioScorer").hidden = !$("#studioScorer").hidden; scorerUI.render(); };

    // ---------- room ----------
    let peer, rt = null, rtCode = null;
    const ice = await getIce();
    function openRealtime() {
      if (!sb || rtCode === code) return;
      if (rt) sb.removeChannel(rt);
      rtCode = code; rt = roomChannel(code);
      rt.on("broadcast", { event: "act" }, ({ payload }) => { const p = presence.get(payload?.from); if (p?.role === "scorer" && payload.a) act(payload.a); })
        .on("broadcast", { event: "hello" }, () => broadcast())
        .on("presence", { event: "sync" }, () => {
          presence.clear(); const st = rt.presenceState();
          for (const k in st) if (k !== deviceId && st[k][0]) presence.set(k, st[k][0]);
          for (const id of [...calls.keys()]) if (!presence.has(id)) { calls.get(id)?.close(); calls.delete(id); removeSource(id); }
          updDev();
        })
        .on("presence", { event: "join" }, ({ key, newPresences }) => { const m = newPresences?.[0]; if (key !== deviceId && m) msg(`${m.name} joined as ${m.role}.`); })
        .on("presence", { event: "leave" }, ({ key, leftPresences }) => { const m = leftPresences?.[0]; if (key !== deviceId && m) msg(`${m.name} left.`); })
        .subscribe(async st => {
          if (st === "SUBSCRIBED") { await rt.track({ role: "studio", name: devName(), device: deviceInfo(), since: Date.now() }); broadcast(); }
          if (st === "CHANNEL_ERROR" || st === "TIMED_OUT") msg("Room network problem — retrying…");
        });
    }
    function openRoom() {
      peer = new Peer(PEER_PREFIX + code, peerOpts(ice));
      peer.on("open", () => { currentRoom = code; LS.set("mdh_room_code", code); openRealtime(); msg(`${NATIVE ? nativeStatus() : platStatus()} · Room ${code} (Invite adds phones — optional).`); ping("room_open", { code }); });
      peer.on("error", e => {
        if (e.type === "unavailable-id") { code = newCode(); peer.destroy(); openRoom(); return; }
        if (e.type !== "peer-unavailable") msg("Camera link: " + e.type);
      });
      peer.on("disconnected", () => { setTimeout(() => { try { peer.reconnect(); } catch {} }, 2000); });
      peer.on("call", call => {
        const id = call.metadata?.deviceId || call.peer, name = call.metadata?.name || "Camera";
        calls.get(id)?.close(); calls.set(id, call);
        call.answer();
        call.on("stream", st => addSource(id, st, name));
        call.on("close", () => { if (calls.get(id) === call) { calls.delete(id); removeSource(id); } });
        call.peerConnection?.addEventListener("connectionstatechange", () => { if (call.peerConnection.connectionState === "failed") { msg(`${name}: video could not get through the network.`); } });
      });
    }
    openRoom();
    function updDev() { $("#devCount").textContent = presence.size; }

    // ---------- invite ----------
    $("#btnInvite").onclick = () => {
      const base = location.origin + location.pathname;
      const link = r => `${base}?join=${code}&role=${r}`;
      const body = dialog(`<h3>Add a phone</h3><div class="code">${code}</div>
        <p class="note" style="text-align:center">Other phones open MDH Live, enter this code and tap Camera or Scorer — or scan:</p>
        <div class="row2"><button type="button" data-r="camera" class="gold">Camera QR</button><button type="button" data-r="scorer">Scorer QR</button></div>
        <div id="qr"></div><p class="note" id="qrl" style="word-break:break-all;text-align:center"></p>
        <div class="btns"><button type="button" id="shareL">Share link</button><button value="x">Close</button></div>`);
      let role = "camera";
      const draw = () => {
        const q = body.querySelector("#qr"); q.innerHTML = "";
        new QRCode(q, { text: link(role), width: 200, height: 200 });
        body.querySelector("#qrl").textContent = link(role);
        body.querySelectorAll("[data-r]").forEach(b => b.className = b.dataset.r === role ? "gold" : "");
      };
      body.querySelectorAll("[data-r]").forEach(b => b.onclick = () => { role = b.dataset.r; draw(); });
      body.querySelector("#shareL").onclick = () => navigator.share ? navigator.share({ title: "Join MDH Live", text: `Join my MDH Live room ${code} as ${role}`, url: link(role) }).catch(() => {}) : navigator.clipboard?.writeText(link(role));
      draw();
    };

    // ---------- devices ----------
    $("#btnDevices").onclick = () => {
      const rows = [...presence.entries()].map(([id, c]) => {
        const vid = c.role === "camera" ? (sources.has(id) ? " · video ✓" : " · video connecting…") : "";
        return `<div class="dev"><div><b>${esc(c.name)}</b> — ${esc(c.role)}${vid}<small>${esc(c.device?.model || "")} · ${esc(c.device?.screen || "")} · joined ${new Date(c.since).toLocaleTimeString()}</small></div><button type="button" class="red" data-k="${esc(id)}">Remove</button></div>`;
      }).join("") || `<p class="note">No other phones yet. Tap Invite.</p>`;
      const body = dialog(`<h3>Connected phones</h3><div class="dev"><div><b>${esc(devName())}</b> — studio (this phone)</div></div>${rows}<div class="btns"><button value="x">Close</button></div>`);
      body.querySelectorAll("[data-k]").forEach(b => b.onclick = () => {
        const id = b.dataset.k, c = presence.get(id);
        rt?.send({ type: "broadcast", event: "kick", payload: { deviceId: id } });
        calls.get(id)?.close(); calls.delete(id); removeSource(id);
        ping("kick", { name: c?.name, deviceId: id });
        b.closest(".dev").remove();
      });
    };

    // ---------- where to go live (Restream: one-click account connect for YouTube / Facebook / TikTok) ----------
    const RESTREAM_CHANNELS = "https://app.restream.io/channels";
    const RESTREAM_HOME = "https://app.restream.io/";
    const platStatus = () => settings.whip ? (settings.whipLabel || "Restream") + " ready — Go Live sends to every channel switched on there." : "Not connected yet — tap ⚙ → Connect accounts.";
    $("#btnSettings").onclick = () => (NATIVE ? openNativeSettings() : openSettings());

    // ---------- Android app: go live directly to platforms (no Restream needed) ----------
    const PLATS = {
      facebook: { label: "Facebook", icon: "📘", server: "rtmps://live-api-s.facebook.com:443/rtmp/", open: "https://www.facebook.com/live/producer", hint: "Facebook's phone app can't show a stream key. This opens Live Producer in Chrome: tap Chrome's ⋮ menu → tick <b>Desktop site</b> → choose your Page → <b>Streaming software</b> → copy the <b>Stream key</b>, then come back here and paste it." },
      youtube: { label: "YouTube", icon: "▶️", server: "rtmp://a.rtmp.youtube.com/live2", open: "https://studio.youtube.com/channel/UC/livestreaming", hint: "Opens YouTube Studio in Chrome (tick <b>Desktop site</b> in Chrome's ⋮ menu) → Go live → Stream → copy the <b>Stream key</b>. First time, YouTube can take up to 24 h to allow live streaming." },
      tiktok: { label: "TikTok", icon: "🎵", server: "", open: "https://livecenter.tiktok.com/producer", hint: "TikTok LIVE Producer → copy Server URL and Stream key (only for accounts TikTok allows)." },
      instagram: { label: "Instagram", icon: "📸", server: "", open: "https://www.instagram.com/", hint: "Instagram on a computer → Create → Live video → copy Stream URL and Stream key." },
      twitch: { label: "Twitch", icon: "🟣", server: "rtmp://live.twitch.tv/app", open: "https://dashboard.twitch.tv/settings/stream", hint: "Twitch Creator Dashboard → Settings → Stream → copy Primary Stream key." },
      kick: { label: "Kick", icon: "🟢", server: "", open: "https://kick.com/dashboard/settings/stream", hint: "Kick dashboard → Settings → Stream URL & Key." },
      restream: { label: "Restream", icon: "🔁", server: "rtmp://live.restream.io/live", open: "https://app.restream.io/", hint: "Restream → stream setup → RTMP tab → copy Stream key." },
      custom: { label: "Other (RTMP)", icon: "📡", server: "", open: "", hint: "Any platform that gives an RTMP / RTMPS server and key." }
    };
    const plats = Object.assign({}, LS.get("mdh_platforms", {}));
    const platOn = () => Object.entries(plats).filter(([k, v]) => PLATS[k] && v?.on && ((k === "facebook" && v.mode === "api" && v.pageId) || (v.key && (v.server || PLATS[k].server))));
    const targetUrl = (k, v) => { const sv = (v.server || PLATS[k].server).trim(); return sv.endsWith("/") ? sv + v.key : sv + "/" + v.key; };
    function openNativeSettings() {
      const body = dialog(`<h3>Studio settings</h3>
        <b>Go live directly to</b> <span class="note">(switch on one or several)</span>
        <div class="plats">${Object.entries(PLATS).map(([k, P]) => { const v = plats[k]; const con = v?.key || v?.mode === "api"; return `<div class="plat"><button type="button" data-plat="${k}" class="${con ? "gold" : ""}">${P.icon} ${P.label} ${con ? "✓" : "＋"}</button>${con ? `<label class="tog"><input type="checkbox" data-pon="${k}" ${v.on ? "checked" : ""}> live here</label>` : ""}</div>`; }).join("")}</div>
        <p class="note">Each extra platform sends another copy of the video — 2 platforms ≈ 2–3 GB per hour of data. Needs a strong signal.</p>
        <div class="row2"><label class="fld">Layout<select name="orient"><option value="landscape" ${settings.orient !== "portrait" ? "selected" : ""}>Landscape (YouTube/FB)</option><option value="portrait" ${settings.orient === "portrait" ? "selected" : ""}>Portrait (TikTok/IG)</option></select></label>
        <label class="fld">Quality<select name="quality"><option value="720" ${settings.quality !== "480" ? "selected" : ""}>720p</option><option value="480" ${settings.quality === "480" ? "selected" : ""}>480p (weak data)</option></select></label></div>
        <label class="fld"><input type="checkbox" name="overlay" ${settings.overlay ? "checked" : ""} style="width:auto"> Show scoreboard on stream</label>
        <div class="row2"><label class="fld">Scoreboard side<select name="sbPos"><option value="right" ${settings.sbPos !== "left" ? "selected" : ""}>Right</option><option value="left" ${settings.sbPos === "left" ? "selected" : ""}>Left</option></select></label>
        <label class="fld">Scoreboard size<select name="sbSize">${["s","m","l"].map(k => `<option value="${k}" ${settings.sbSize === k ? "selected" : ""}>${{s:"Small",m:"Medium",l:"Large"}[k]}</option>`).join("")}</select></label></div>
        <label class="fld">Logo size<select name="logoSize">${["s","m","l"].map(k => `<option value="${k}" ${settings.logoSize === k ? "selected" : ""}>${{s:"Small",m:"Medium",l:"Large"}[k]}</option>`).join("")}</select></label>
        <p class="note">The Malawi Darts Hub logo is always on the stream.</p>
        <div class="btns"><button value="cancel">Close</button><button value="save" class="gold">Save</button></div>`, (rv, f) => {
        if (rv?.startsWith?.("plat:")) return platformDialog(rv.slice(5));
        if (rv !== "save") return;
        const relayout = f.orient !== settings.orient || f.quality !== settings.quality;
        Object.assign(settings, { orient: f.orient, quality: f.quality, overlay: !!f.overlay, sbPos: f.sbPos, sbSize: f.sbSize, logoSize: f.logoSize });
        LS.set("mdh_studio_settings", settings); lastOverlayKey = "";
        if (relayout) {
          if (isLive) msg("Layout changes apply after you end the live.");
          else { sizeCanvas(); MDHNative.startStudio(settings.orient !== "portrait", +settings.quality || 720); }
        }
        msg(nativeStatus());
      });
      body.querySelectorAll("[data-plat]").forEach(b => b.onclick = () => $("#dlg").close("plat:" + b.dataset.plat));
      body.querySelectorAll("[data-pon]").forEach(c => c.onchange = () => { plats[c.dataset.pon].on = c.checked; LS.set("mdh_platforms", plats); });
    }
    async function facebookDialog() {
      const v = plats.facebook || {}, u = FB.user();
      const body = dialog(`<h3>📘 Facebook</h3>
        ${v.mode === "api" ? `<p>Connected to <b>${esc(v.pageName || "your Page")}</b> ✓</p>` : ""}
        <button type="button" class="gold big" id="fbLogin">🔗 ${u ? "Reconnect" : "Connect with Facebook"}</button>
        <p class="note">Logs in on Facebook's own page (in Chrome) and comes back here. Then pick the Page to go live on — no stream key needed. Login lasts about an hour or two; tap Connect again before a match if it expires.</p>
        <div id="fbPages">${u ? '<p class="note">Loading your Pages…</p>' : ""}</div>
        <details><summary class="note">Or paste a stream key instead</summary>
          <label class="fld">Server URL<input name="server" value="${esc(v.server || PLATS.facebook.server)}"></label>
          <label class="fld">Stream key<input name="key" type="password" value="${esc(v.key || "")}"></label></details>
        <div class="btns">${v.key || v.mode ? '<button value="remove" class="red">Remove</button>' : ""}<button value="cancel">Back</button><button value="save" class="gold">Save</button></div>`, (rv, f) => {
        if (rv === "remove") delete plats.facebook;
        else if (rv === "save") {
          const pick = body.querySelector("input[name=fbpage]:checked");
          if (pick) plats.facebook = { on: true, mode: "api", pageId: pick.value, pageName: pick.dataset.name };
          else if (f.key?.trim()) plats.facebook = { on: true, server: f.server.trim(), key: f.key.trim() };
        }
        LS.set("mdh_platforms", plats); msg(nativeStatus()); openNativeSettings();
      });
      body.querySelector("#fbLogin").onclick = () => openExt(FB.loginUrl());
      if (u) {
        try {
          const pages = await FB.pages();
          body.querySelector("#fbPages").innerHTML = pages.length
            ? "<b>Go live on:</b>" + pages.map(p => `<label class="fld" style="display:flex;gap:8px;align-items:center"><input type="radio" name="fbpage" value="${esc(p.id)}" data-name="${esc(p.name)}" style="width:auto" ${v.pageId === p.id ? "checked" : ""}> ${esc(p.name)}</label>`).join("")
            : '<p class="note">No Pages found. Make sure you are an admin of the Page and allowed all permissions when connecting.</p>';
        } catch (e) { body.querySelector("#fbPages").innerHTML = `<p class="note">${esc(e.message)}</p>`; }
      }
    }
    function platformDialog(k) {
      if (k === "facebook" && FB.enabled) return facebookDialog();
      const P = PLATS[k], v = plats[k] || {};
      const body = dialog(`<h3>${P.icon} ${P.label}</h3>
        <p class="note">${P.hint}</p>
        ${P.open ? `<button type="button" class="gold big" id="openP">1 · Open ${P.label} (log in to the account you want)</button>` : ""}
        <label class="fld">Server URL<input name="server" value="${esc(v.server || P.server)}" placeholder="rtmp://… or rtmps://…"></label>
        <label class="fld">${P.open ? "2 · " : ""}Stream key<div style="display:flex;gap:6px"><input name="key" type="password" value="${esc(v.key || "")}" placeholder="paste stream key"><button type="button" id="pasteK" style="margin-top:6px">Paste</button></div></label>
        <div class="btns">${v.key ? '<button value="remove" class="red">Remove</button>' : ""}<button value="cancel">Back</button><button value="save" class="gold">Save</button></div>`, (rv, f) => {
        if (rv === "remove") delete plats[k];
        else if (rv === "save" && f.key.trim()) plats[k] = { on: true, server: f.server.trim(), key: f.key.trim() };
        LS.set("mdh_platforms", plats); msg(nativeStatus()); openNativeSettings();
      });
      body.querySelector("#openP")?.addEventListener("click", () => openExt(P.open));
      body.querySelector("#pasteK").onclick = async () => { try { body.querySelector("[name=key]").value = (await navigator.clipboard.readText()).trim(); } catch { alert("Long-press the box and choose Paste."); } };
    }
    const nativeStatus = () => { const on = platOn().map(([k]) => PLATS[k].label); return on.length ? "Go Live sends to: " + on.join(" + ") : "No platform switched on — tap ⚙."; };
    const destState = {};
    window.MDHNativeEvent = e => {
      destState[e.index] = e;
      const all = Object.values(destState);
      const live = all.filter(d => d.state === "live").map(d => d.name);
      const bad = all.filter(d => d.state === "failed").map(d => `${d.name} (${d.message || "failed"})`);
      const pend = all.filter(d => d.state === "connecting" || d.state === "retrying").map(d => d.name);
      if (live.length) { onLive(); }
      msg((live.length ? "LIVE on " + live.join(" + ") : "") + (pend.length ? (live.length ? " · " : "") + "connecting " + pend.join(", ") : "") + (bad.length ? " · ✗ " + bad.join(", ") : ""));
      if (!live.length && !pend.length && isLive) stopLive();
      if (!live.length && !pend.length && wantLive && bad.length) { wantLive = false; $("#btnLive").textContent = "Go Live"; $("#btnLive").className = "gold"; }
    };
    let fbLive = null;
    async function nativeGoLive() {
      const on = platOn();
      if (!on.length) { openNativeSettings(); msg("Switch on at least one platform first."); return; }
      const dests = [];
      for (const [k, v] of on) {
        if (k === "facebook" && v.mode === "api") {
          try {
            msg("Creating the Facebook live post…");
            const page = (await FB.pages()).find(p => p.id === v.pageId);
            if (!page) throw new Error("Page not found — reconnect Facebook");
            const title = state.title || `${state.players[0].name} vs ${state.players[1].name}`;
            const lv = await FB.call(`${page.id}/live_videos`, { status: "LIVE_NOW", title, description: `${title} — live on Malawi Darts Hub 🎯 #MalawiDartsHub`, access_token: page.access_token }, "POST");
            fbLive = { id: lv.id, token: page.access_token };
            dests.push({ name: "Facebook · " + page.name, url: lv.secure_stream_url || lv.stream_url });
          } catch (e) { msg("Facebook: " + e.message + (/followers/i.test(e.message) ? "" : " (tap ⚙ → Facebook → Reconnect)")); alert("Facebook: " + e.message); }
        } else dests.push({ name: PLATS[k].label, url: targetUrl(k, v) });
      }
      if (!dests.length) return;
      for (const k in destState) delete destState[k];
      wantLive = true; $("#btnLive").textContent = "Connecting…";
      if (!MDHNative.goLive(JSON.stringify(dests))) { wantLive = false; $("#btnLive").textContent = "Go Live"; msg("Could not start — check the stream keys."); }
      else ping("go_live", { direct: dests.map(d => d.name) });
    }

    function openSettings() {
      const body = dialog(`<h3>Studio settings</h3>
        <b>Connect your accounts</b>
        <p class="note">MDH Live goes out through <b>Restream</b>. There you connect YouTube, Facebook, TikTok… with one tap each, using whichever account you choose. Do it once per phone owner.</p>
        <button type="button" class="gold big" id="rsChan">1 · Connect YouTube / Facebook / TikTok</button>
        <button type="button" class="big" id="rsWhip">2 · Get my Restream WHIP link</button>
        <p class="note">In Restream: open your stream setup → <b>WHIP</b> tab → copy the Stream URL.</p>
        <button type="button" class="big" id="rsPick">🎚 Choose where to go live (one or many)</button>
        <p class="note">On that Restream page each connected platform has an <b>ON/OFF</b> switch — turn on only Facebook, only YouTube, only TikTok, or any mix (also Instagram, X, LinkedIn, Twitch, Kick…). Go Live follows those switches.</p>
        <label class="fld">3 · Paste the WHIP link<div style="display:flex;gap:6px"><input name="whip" type="password" value="${esc(settings.whip)}" placeholder="https://…"><button type="button" id="pasteW" style="margin-top:6px">Paste</button></div></label>
        <details><summary class="note">Advanced: another WHIP server</summary>
          <label class="fld">Label<input name="whipLabel" value="${esc(settings.whipLabel || "")}" placeholder="Restream"></label>
          <label class="fld">Bearer token (leave empty for Restream)<input name="whipToken" type="password" value="${esc(settings.whipToken)}"></label></details>
        <div class="row2"><label class="fld">Layout<select name="orient"><option value="landscape" ${settings.orient === "landscape" ? "selected" : ""}>Landscape (YouTube/FB)</option><option value="portrait" ${settings.orient === "portrait" ? "selected" : ""}>Portrait (TikTok)</option></select></label>
        <label class="fld">Quality<select name="quality"><option value="720" ${settings.quality === "720" ? "selected" : ""}>720p</option><option value="480" ${settings.quality === "480" ? "selected" : ""}>480p (weak data)</option></select></label></div>
        <label class="fld"><input type="checkbox" name="overlay" ${settings.overlay ? "checked" : ""} style="width:auto"> Show scoreboard on stream</label>
        <div class="row2"><label class="fld">Scoreboard side<select name="sbPos"><option value="right" ${settings.sbPos !== "left" ? "selected" : ""}>Right</option><option value="left" ${settings.sbPos === "left" ? "selected" : ""}>Left</option></select></label>
        <label class="fld">Scoreboard size<select name="sbSize">${["s","m","l"].map(k => `<option value="${k}" ${settings.sbSize === k ? "selected" : ""}>${{s:"Small",m:"Medium",l:"Large"}[k]}</option>`).join("")}</select></label></div>
        <label class="fld">Logo size<select name="logoSize">${["s","m","l"].map(k => `<option value="${k}" ${settings.logoSize === k ? "selected" : ""}>${{s:"Small",m:"Medium",l:"Large"}[k]}</option>`).join("")}</select></label>
        <p class="note">The Malawi Darts Hub logo is always on the stream.</p>
        <div class="btns"><button value="cancel">Close</button><button value="save" class="gold">Save</button></div>`, (rv, f) => {
        if (rv !== "save") return;
        Object.assign(settings, { whip: f.whip.trim(), whipLabel: f.whipLabel.trim(), whipToken: f.whipToken.trim(), orient: f.orient, quality: f.quality, overlay: !!f.overlay, sbPos: f.sbPos, sbSize: f.sbSize, logoSize: f.logoSize });
        LS.set("mdh_studio_settings", settings); msg(platStatus());
        if (settings.whip) ping("connect_output", { via: settings.whipLabel || "Restream" });
        if (!isLive && !recorder) sizeCanvas(); else msg("Layout changes apply after you stop live/recording.");
      });
      body.querySelector("#rsChan").onclick = () => window.open(RESTREAM_CHANNELS, "_blank");
      body.querySelector("#rsWhip").onclick = () => window.open(RESTREAM_HOME, "_blank");
      body.querySelector("#rsPick").onclick = () => window.open(RESTREAM_HOME, "_blank");
      body.querySelector("#pasteW").onclick = async () => { try { body.querySelector("[name=whip]").value = (await navigator.clipboard.readText()).trim(); } catch { alert("Long-press the box and choose Paste."); } };
    }

    // ---------- output stream ----------
    function outStream() {
      const ms = cv.captureStream(30);
      if (micTrack) ms.addTrack(micTrack);
      return ms;
    }

    // ---------- go live (WHIP) ----------
    let pc = null, whipResource = null, liveStart = 0, liveTimer = null, wantLive = false;
    $("#btnLive").onclick = () => (isLive || wantLive ? stopLive() : goLive().catch(e => { msg("Go live failed: " + e.message); stopLive(); }));
    async function goLive() {
      if (NATIVE) return nativeGoLive();
      if (!settings.whip) { openSettings(); msg("Connect your YouTube / Facebook / TikTok first (step 1–3)."); return; }
      wantLive = true; $("#btnLive").textContent = "Connecting…";
      const url = settings.whip;
      const iceServers = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun.cloudflare.com:3478" }];
      pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
      const ms = outStream();
      for (const t of ms.getTracks()) {
        const tr = pc.addTransceiver(t, { direction: "sendonly", streams: [ms] });
        if (t.kind === "video" && tr.setCodecPreferences && RTCRtpSender.getCapabilities) {
          const caps = RTCRtpSender.getCapabilities("video").codecs;
          const h264 = caps.filter(c => /h264/i.test(c.mimeType)); if (h264.length) try { tr.setCodecPreferences([...h264, ...caps.filter(c => !/h264/i.test(c.mimeType))]); } catch {}
        }
      }
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise(res => { if (pc.iceGatheringState === "complete") return res(); const t = setTimeout(res, 5000); pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); } }); });
      const headers = { "Content-Type": "application/sdp" };
      if (settings.whipToken) headers.Authorization = "Bearer " + settings.whipToken;
      const res = await fetch(url, { method: "POST", headers, body: pc.localDescription.sdp });
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 || res.status === 404 ? "the WHIP link was refused — copy it again from Restream" : `server said ${res.status}`);
      const loc = res.headers.get("Location"); whipResource = loc ? new URL(loc, url).href : null;
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
      for (const s of pc.getSenders()) if (s.track?.kind === "video") {
        const p = s.getParameters(); p.encodings = p.encodings?.length ? p.encodings : [{}];
        p.encodings[0].maxBitrate = settings.quality === "480" ? 1200000 : 2500000; s.setParameters(p).catch(() => {});
      }
      pc.onconnectionstatechange = () => {
        const st = pc?.connectionState;
        if (st === "connected") onLive();
        if ((st === "failed" || st === "disconnected") && wantLive) { msg("Stream dropped — reconnecting…"); retryLive(); }
      };
    }
    let retrying = false;
    async function retryLive() {
      if (retrying) return; retrying = true;
      try { pc?.close(); } catch {} pc = null;
      await new Promise(r => setTimeout(r, 2500));
      retrying = false;
      if (wantLive) goLive().catch(() => retryLive());
    }
    function onLive() {
      if (!isLive) { liveStart = Date.now(); ping("go_live", { orient: settings.orient }); }
      isLive = true; $("#liveBadge").hidden = false; $("#btnLive").textContent = "End Live"; $("#btnLive").className = "red";
      msg("You are LIVE on every channel switched on in Restream — keep this app open on screen.");
      clearInterval(liveTimer);
      liveTimer = setInterval(() => { const s = Math.floor((Date.now() - liveStart) / 1000); $("#liveTime").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; }, 1000);
    }
    function stopLive() {
      if (NATIVE) { try { MDHNative.endLive(); } catch {} }
      if (typeof fbLive !== "undefined" && fbLive) { FB.call(fbLive.id, { end_live_video: "true", access_token: fbLive.token }, "POST").catch(() => {}); fbLive = null; }
      wantLive = false;
      if (whipResource) fetch(whipResource, { method: "DELETE", headers: settings.whipToken ? { Authorization: "Bearer " + settings.whipToken } : {} }).catch(() => {});
      whipResource = null;
      try { pc?.close(); } catch {} pc = null;
      if (isLive) ping("stop_live", { seconds: Math.round((Date.now() - liveStart) / 1000) });
      isLive = false; clearInterval(liveTimer);
      $("#liveBadge").hidden = true; $("#btnLive").textContent = "Go Live"; $("#btnLive").className = "gold";
    }

    // ---------- record ----------
    let recorder = null, chunks = [];
    if (NATIVE) { $("#btnRec").textContent = "🔄 Flip"; $("#btnRec").onclick = () => MDHNative.flipCamera(); }
    else $("#btnRec").onclick = () => {
      if (recorder) { recorder.stop(); return; }
      const type = ["video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"].find(t => window.MediaRecorder?.isTypeSupported?.(t));
      recorder = new MediaRecorder(outStream(), type ? { mimeType: type, videoBitsPerSecond: 3000000 } : undefined);
      chunks = [];
      recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder.mimeType });
        const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
        a.download = `MDH-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.${/mp4/.test(recorder.mimeType) ? "mp4" : "webm"}`;
        a.click(); recorder = null; $("#recBadge").hidden = true; $("#btnRec").textContent = "Record";
      };
      recorder.start(1000); $("#recBadge").hidden = false; $("#btnRec").textContent = "Stop rec";
    };

    window.__mdhStudio = { get state() { return state; }, sources, presence, addSource, get code() { return code; }, draw };
  }

  // =====================================================================
  // JOINING PHONES (camera / scorer)
  // =====================================================================
  function joinRoom(role, code, h) {
    if (!sb) throw new Error("Room service not configured");
    let studioHere = false, closed = false;
    const ch = roomChannel(code);
    const status = () => { if (!closed) h.status(studioHere ? `Connected to room ${code}` : `Waiting for Studio ${code}… (is it open?)`); };
    ch.on("broadcast", { event: "state" }, ({ payload }) => h.state?.(payload?.state))
      .on("broadcast", { event: "kick" }, ({ payload }) => {
        if (payload?.deviceId !== deviceId) return;
        closed = true; h.status("Removed by the Studio."); h.kicked?.(); sb.removeChannel(ch);
      })
      .on("presence", { event: "sync" }, () => {
        const st = ch.presenceState();
        const has = Object.values(st).some(a => a.some(m => m.role === "studio"));
        if (has !== studioHere) { studioHere = has; h.studio?.(has); }
        status();
      })
      .subscribe(async st => {
        if (st === "SUBSCRIBED") { await ch.track({ role, name: devName(), device: deviceInfo(), since: Date.now() }); ch.send({ type: "broadcast", event: "hello", payload: {} }); status(); }
        else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT") h.status("Network problem — retrying…");
      });
    return {
      send(a) { if (!studioHere) return false; ch.send({ type: "broadcast", event: "act", payload: { from: deviceId, a } }); return true; },
      leave() { closed = true; sb.removeChannel(ch); },
      get studioHere() { return studioHere; }
    };
  }

  async function startCamera() {
    const code = joinCode(); currentRole = "camera"; currentRoom = code;
    await guard("join_camera", { code });
    LS.set("mdh_dev_name", $("#devName").value.trim());
    show("camera"); keepAwake();
    let facing = "environment";
    let stream = await getCam(facing, false);
    $("#camVid").srcObject = stream;
    let roomText = "Joining…", vidText = "", stopped = false;
    const paint = () => ($("#camStatus").textContent = roomText + (vidText ? " · " + vidText : ""));
    const ice = await getIce();
    let peer = null, call = null, watchdog = null;
    function startPeer() {
      peer = new Peer(peerOpts(ice));
      peer.on("open", () => placeCall());
      peer.on("error", e => { if (e.type === "peer-unavailable") { vidText = "Studio camera link not ready…"; paint(); } setTimeout(placeCall, 4000); });
      peer.on("disconnected", () => { try { peer.reconnect(); } catch {} });
    }
    function placeCall() {
      if (stopped || !peer?.open || !room.studioHere) return;
      if (call && call.peerConnection?.connectionState === "connected") return;
      try { call?.close(); } catch {}
      vidText = "sending video…"; paint();
      call = peer.call(PEER_PREFIX + code, stream, { metadata: { name: devName(), deviceId } });
      const pc = call.peerConnection;
      pc?.addEventListener("connectionstatechange", () => {
        const st = pc.connectionState;
        if (st === "connected") { vidText = "video on Studio ✓"; clearTimeout(watchdog); }
        if (st === "failed" || st === "disconnected") { vidText = "video lost — retrying…"; setTimeout(placeCall, 3000); }
        paint();
      });
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (pc?.connectionState !== "connected") {
          vidText = "video can't get through this network — put both phones on the same Wi-Fi / hotspot";
          paint(); setTimeout(placeCall, 8000);
        }
      }, 20000);
    }
    const room = joinRoom("camera", code, {
      status: t => { roomText = t; paint(); },
      studio: here => { if (here) setTimeout(placeCall, 800); else { vidText = ""; paint(); } },
      kicked: () => { stopped = true; try { call?.close(); peer?.destroy(); } catch {} stream.getTracks().forEach(t => t.stop()); }
    });
    startPeer();
    $("#camFlip").onclick = async () => {
      facing = facing === "environment" ? "user" : "environment";
      const ns = await getCam(facing, false);
      const nt = ns.getVideoTracks()[0];
      const sender = call?.peerConnection?.getSenders().find(s => s.track?.kind === "video");
      if (sender) await sender.replaceTrack(nt);
      stream.getTracks().forEach(t => t.stop()); stream = ns; $("#camVid").srcObject = ns;
    };
    $("#camLeave").onclick = () => { stopped = true; room.leave(); try { peer?.destroy(); } catch {} stream.getTracks().forEach(t => t.stop()); location.href = location.pathname; };
  }

  async function startScorer() {
    const code = joinCode(); currentRole = "scorer"; currentRoom = code;
    await guard("join_scorer", { code });
    LS.set("mdh_dev_name", $("#devName").value.trim());
    show("scorer"); keepAwake();
    let state = null;
    const room = joinRoom("scorer", code, {
      status: t => ($("#scStatus").textContent = t),
      state: st => { if (st) { state = st; ui.render(); } }
    });
    const ui = MDHScore.mountScorer($("#scorerPanel"), () => state, a => { if (!room.send(a)) alert("The Studio phone isn't connected yet."); });
    $("#scLeave").onclick = () => { room.leave(); location.href = location.pathname; };
  }
})();
