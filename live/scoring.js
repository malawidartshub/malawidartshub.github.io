// MDH Live — X01 scoring engine (shared by Studio and Scorer phones, web + Android)
// Supports singles (1 v 1) and pairs (2 v 2), any start score, "Best of N" or "First to N" legs,
// double-out or straight-out finishes.
(function () {
  const IMPOSSIBLE = new Set([163, 166, 169, 172, 173, 175, 176, 178, 179]);

  function newSide(name, members, game) {
    return {
      name, members: members.filter(Boolean),
      legs: 0, remaining: game, darts: 0, scored: 0, last: null, n180: 0, n140: 0, n100: 0, hiOut: 0,
      memberStats: members.filter(Boolean).map(() => ({ darts: 0, scored: 0 }))
    };
  }

  function newMatch(o = {}) {
    let game = Math.round(+o.game === -1 ? +o.customGame : +o.game) || 501;
    game = Math.max(2, Math.min(9999, game));
    const pairs = o.mode === "pairs";
    const format = o.format === "firstto" ? "firstto" : "bestof";
    const target = Math.max(1, Math.min(99, Math.round(+o.target || +o.bestOf || (format === "firstto" ? 3 : 5))));
    const p1 = o.p1 || (pairs ? "Team A" : "Player 1"), p2 = o.p2 || (pairs ? "Team B" : "Player 2");
    const m1 = pairs ? [o.a1 || "A1", o.a2 || "A2"] : [], m2 = pairs ? [o.b1 || "B1", o.b2 || "B2"] : [];
    return {
      v: 2, title: o.title || "", game, mode: pairs ? "pairs" : "singles", format, target,
      doubleOut: o.doubleOut !== false && o.doubleOut !== "off",
      players: [newSide(p1, m1, game), newSide(p2, m2, game)],
      thrower: 0, legStarter: 0, leg: 1, turn: 0, winner: null, flash: null, history: []
    };
  }

  // upgrade old saved matches
  function norm(s) {
    if (!s) return newMatch();
    if (!s.v || s.v < 2) {
      s.mode = "singles"; s.format = "bestof"; s.target = s.bestOf || 5; s.doubleOut = true; s.turn = 0;
      s.players.forEach(p => { p.members = []; p.memberStats = []; });
      s.v = 2;
    }
    return s;
  }

  const legsNeeded = s => (s.format === "firstto" ? s.target : Math.floor(s.target / 2) + 1);
  const formatLabel = s => (s.format === "firstto" ? `First to ${s.target}` : `Best of ${s.target}`);
  // who in a pair throws: each side's visits alternate between its two members
  function currentMember(s, side) {
    const p = s.players[side], n = p.members?.length || 0;
    if (!n) return -1;
    const t = s.turn || 0;
    const k = side === s.legStarter ? Math.ceil(t / 2) : Math.floor(t / 2); // this side's next visit in the leg
    const legOffset = Math.floor((s.leg - 1) / 2);                          // partners take turns opening legs
    return (k + legOffset) % n;
  }
  const throwerName = s => {
    const p = s.players[s.thrower], m = currentMember(s, s.thrower);
    return m >= 0 ? p.members[m] : p.name;
  };

  function snapshot(s) { const c = JSON.parse(JSON.stringify(s)); c.history = []; return c; }

  function apply(state, action) {
    let s = norm(JSON.parse(JSON.stringify(state)));
    switch (action.t) {
      case "setup": return newMatch(action);
      case "rename": {
        if (action.p1) s.players[0].name = action.p1;
        if (action.p2) s.players[1].name = action.p2;
        if (s.mode === "pairs") {
          if (action.a1) s.players[0].members[0] = action.a1;
          if (action.a2) s.players[0].members[1] = action.a2;
          if (action.b1) s.players[1].members[0] = action.b1;
          if (action.b2) s.players[1].members[1] = action.b2;
        }
        if (action.title !== undefined) s.title = action.title;
        return s;
      }
      case "undo": {
        const prev = s.history.pop();
        if (!prev) return s;
        prev.history = s.history;
        return prev;
      }
      case "score": {
        if (s.winner !== null) return s;
        const v = Math.round(+action.v);
        if (!(v >= 0 && v <= 180) || IMPOSSIBLE.has(v)) return s;
        const before = snapshot(s);
        const side = s.thrower, p = s.players[side], mi = currentMember(s, side);
        const ms = mi >= 0 ? p.memberStats[mi] : null;
        const rem = p.remaining - v;
        const bust = action.bust || rem < 0 || (s.doubleOut && rem === 1);
        p.darts += 3; if (ms) ms.darts += 3;
        if (bust) {
          p.last = "BUST";
          s.flash = { text: "BUST", at: Date.now() };
        } else if (rem === 0) {
          p.scored += v; if (ms) ms.scored += v;
          p.last = v; p.remaining = 0; p.hiOut = Math.max(p.hiOut, v); p.legs += 1;
          if (p.legs >= legsNeeded(s)) {
            s.winner = side;
            s.flash = { text: `${p.name} WINS THE MATCH!`, at: Date.now() };
          } else {
            s.flash = { text: `GAME SHOT — ${v} checkout by ${mi >= 0 ? p.members[mi] : p.name}!`, at: Date.now() };
            s.leg += 1; s.legStarter = 1 - s.legStarter; s.turn = 0;
            s.players.forEach(pl => (pl.remaining = s.game));
            s.thrower = s.legStarter;
          }
          s.history.push(before); trim(s);
          return s;
        } else {
          p.remaining = rem; p.scored += v; if (ms) ms.scored += v; p.last = v;
          if (v === 180) { p.n180++; s.flash = { text: "ONE HUNDRED AND EIGHTY!", at: Date.now() }; }
          else if (v >= 140) p.n140++;
          else if (v >= 100) p.n100++;
        }
        s.turn += 1;
        s.thrower = 1 - s.thrower;
        s.history.push(before); trim(s);
        return s;
      }
      case "next": s.thrower = 1 - s.thrower; s.turn += 1; return s;
    }
    return s;
  }
  function trim(s) { if (s.history.length > 80) s.history.splice(0, s.history.length - 80); }

  const avg = p => (p.darts ? ((p.scored / p.darts) * 3).toFixed(1) : "0.0");

  // ----- checkout suggestions (double-out) -----
  const singles = [];
  for (let i = 20; i >= 1; i--) singles.push(["T" + i, i * 3]);
  singles.push(["25", 25]);
  for (let i = 20; i >= 1; i--) singles.push(["S" + i, i]);
  for (let i = 20; i >= 1; i--) singles.push(["D" + i, i * 2]);
  singles.push(["BULL", 50]);
  const order = [20, 16, 8, 18, 12, 10, 4, 6, 14, 2, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const doubles = order.map(i => ["D" + i, i * 2]).concat([["BULL", 50]]);
  const cache = {};
  function checkout(n) {
    if (n in cache) return cache[n];
    let r = null;
    if (n <= 170 && n >= 2) {
      for (const d of doubles) if (d[1] === n) { r = [d[0]]; break; }
      if (!r) o2: for (const a of singles) for (const d of doubles) if (a[1] + d[1] === n) { r = [a[0], d[0]]; break o2; }
      if (!r) o3: for (const a of singles) for (const b of singles) for (const d of doubles) if (a[1] + b[1] + d[1] === n) { r = [a[0], b[0], d[0]]; break o3; }
    }
    return (cache[n] = r ? r.join(" ") : "");
  }
  const hint = (s, p) => (s.doubleOut && p.remaining <= 170 ? checkout(p.remaining) : "");

  // ----- scorer keypad UI -----
  function mountScorer(el, getState, send) {
    let entry = "";
    el.innerHTML = `
      <div class="matchinfo" data-r="info"></div>
      <div class="sb"><div class="pl" data-p="0"></div><div class="pl" data-p="1"></div></div>
      <div class="entry" data-r="entry"></div>
      <div class="quick">${[26, 41, 45, 60, 81, 85, 100, 121, 140, 180].map(v => `<button data-q="${v}">${v}</button>`).join("")}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(v => `<button data-k="${v}">${v}</button>`).join("")}
        <button data-k="del">⌫</button><button data-k="0">0</button><button data-k="ok" class="gold">OK</button></div>
      <div class="acts3"><button data-a="bust" class="red">BUST</button><button data-a="undo">↶ Undo</button><button data-a="setup">Match setup</button></div>`;
    const q = sel => el.querySelector(sel);
    el.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.k) {
        const k = b.dataset.k;
        if (k === "del") entry = entry.slice(0, -1);
        else if (k === "ok") { if (entry !== "") { send({ t: "score", v: +entry }); entry = ""; } }
        else if (entry.length < 3) entry += k;
        if (+entry > 180) entry = entry.slice(0, -1);
      } else if (b.dataset.q) { send({ t: "score", v: +b.dataset.q }); entry = ""; }
      else if (b.dataset.a === "bust") { send({ t: "score", v: 0, bust: true }); entry = ""; }
      else if (b.dataset.a === "undo") send({ t: "undo" });
      else if (b.dataset.a === "setup") setupDialog(getState(), send);
      render();
    });
    function render() {
      const s0 = getState(); if (!s0) return;
      const s = norm(s0);
      q('[data-r="info"]').textContent = `${s.title ? s.title + " · " : ""}${s.game} · ${formatLabel(s)} legs${s.mode === "pairs" ? " · Pairs" : ""}${s.doubleOut ? "" : " · straight out"} · Leg ${s.leg}`;
      s.players.forEach((p, i) => {
        const c = q(`[data-p="${i}"]`), on = s.thrower === i && s.winner === null;
        const mi = currentMember(s, i);
        c.classList.toggle("on", on);
        c.innerHTML = `<div class="nm">${esc(p.name)}</div>
          ${p.members?.length ? `<div class="mem">${p.members.map((m, j) => `<span class="${j === mi && on ? "cur" : ""}">${j === mi && on ? "🎯 " : ""}${esc(m)}</span>`).join(" · ")}</div>` : `<div class="mem">${on ? "🎯 throwing" : "&nbsp;"}</div>`}
          <div class="rem">${p.remaining}</div>
          <div class="co">${on ? hint(s, p) : ""}</div>
          <div class="meta">Legs <b>${p.legs}</b> · Avg ${avg(p)} · Last ${p.last ?? "–"}${p.n180 ? " · 180s " + p.n180 : ""}</div>`;
      });
      q('[data-r="entry"]').textContent = s.winner !== null ? `🏆 ${s.players[s.winner].name}` : (entry || "·");
    }
    return { render };
  }

  function setupDialog(s0, send) {
    const s = s0 ? norm(s0) : newMatch();
    const dlg = document.getElementById("dlg"), body = document.getElementById("dlgBody");
    const presets = [101, 170, 201, 301, 501, 701, 1001];
    const isCustom = !presets.includes(s.game);
    const pairs = s.mode === "pairs";
    const P = s.players;
    body.innerHTML = `<h3>Match setup</h3>
      <label class="fld">Title (shows on stream)<input name="title" value="${esc(s.title || "")}" placeholder="CRDL Wk 5 · KB Snipers vs RBM"></label>
      <div class="seg" data-seg="mode"><button type="button" data-v="singles" class="${pairs ? "" : "gold"}">1 v 1 Singles</button><button type="button" data-v="pairs" class="${pairs ? "gold" : ""}">2 v 2 Pairs</button></div>
      <input type="hidden" name="mode" value="${pairs ? "pairs" : "singles"}">
      <div data-show="singles" ${pairs ? "hidden" : ""}>
        <label class="fld">Player 1<input name="s1" value="${esc(!pairs ? P[0].name : "Player 1")}"></label>
        <label class="fld">Player 2<input name="s2" value="${esc(!pairs ? P[1].name : "Player 2")}"></label>
      </div>
      <div data-show="pairs" ${pairs ? "" : "hidden"}>
        <label class="fld">Team A name<input name="t1" value="${esc(pairs ? P[0].name : "Team A")}"></label>
        <div class="row2"><label class="fld">A · player 1<input name="a1" value="${esc(pairs ? P[0].members[0] || "" : "")}"></label><label class="fld">A · player 2<input name="a2" value="${esc(pairs ? P[0].members[1] || "" : "")}"></label></div>
        <label class="fld">Team B name<input name="t2" value="${esc(pairs ? P[1].name : "Team B")}"></label>
        <div class="row2"><label class="fld">B · player 1<input name="b1" value="${esc(pairs ? P[1].members[0] || "" : "")}"></label><label class="fld">B · player 2<input name="b2" value="${esc(pairs ? P[1].members[1] || "" : "")}"></label></div>
      </div>
      <div class="row2"><label class="fld">Game<select name="game">${presets.map(g => `<option value="${g}" ${s.game === g ? "selected" : ""}>${g}</option>`).join("")}<option value="-1" ${isCustom ? "selected" : ""}>Custom…</option></select></label>
        <label class="fld">Custom start<input name="customGame" type="number" min="2" max="9999" value="${isCustom ? s.game : ""}" placeholder="e.g. 401" ${isCustom ? "" : "disabled"}></label></div>
      <div class="row2"><label class="fld">Format<select name="format"><option value="bestof" ${s.format !== "firstto" ? "selected" : ""}>Best of</option><option value="firstto" ${s.format === "firstto" ? "selected" : ""}>First to</option></select></label>
        <label class="fld">Legs<input name="target" type="number" min="1" max="99" value="${s.target}"></label></div>
      <label class="fld"><input type="checkbox" name="doubleOut" ${s.doubleOut ? "checked" : ""} style="width:auto"> Finish on a double (double out)</label>
      <p class="note" data-r="fmt"></p>
      <div class="btns"><button value="rename">Rename only</button><button value="cancel">Cancel</button><button value="new" class="gold">New match</button></div>`;
    const f = n => body.querySelector(`[name=${n}]`);
    const explain = () => {
      const n = Math.max(1, +f("target").value || 1);
      body.querySelector('[data-r="fmt"]').textContent = f("format").value === "firstto" ? `First to win ${n} legs takes the match.` : `${Math.floor(n / 2) + 1} legs needed to win (best of ${n}).`;
    };
    body.querySelectorAll('[data-seg="mode"] button').forEach(b => b.onclick = () => {
      f("mode").value = b.dataset.v;
      body.querySelectorAll('[data-seg="mode"] button').forEach(x => x.className = x === b ? "gold" : "");
      body.querySelector('[data-show="singles"]').hidden = b.dataset.v !== "singles";
      body.querySelector('[data-show="pairs"]').hidden = b.dataset.v !== "pairs";
    });
    f("game").onchange = () => { f("customGame").disabled = f("game").value !== "-1"; if (!f("customGame").disabled) f("customGame").focus(); };
    f("format").onchange = explain; f("target").oninput = explain; explain();
    dlg.returnValue = "";
    dlg.showModal();
    dlg.onclose = () => {
      const d = Object.fromEntries(new FormData(body));
      const isPairs = d.mode === "pairs";
      const names = isPairs ? { p1: d.t1, p2: d.t2, a1: d.a1, a2: d.a2, b1: d.b1, b2: d.b2 } : { p1: d.s1, p2: d.s2 };
      if (dlg.returnValue === "new") {
        if (d.game === "-1" && !(+d.customGame >= 2)) { alert("Enter a custom start score (2 or more)."); return; }
        send({ t: "setup", title: d.title, mode: d.mode, game: +d.game, customGame: +d.customGame, format: d.format, target: +d.target, doubleOut: !!d.doubleOut, ...names });
      } else if (dlg.returnValue === "rename") send({ t: "rename", title: d.title, ...names });
    };
  }

  function esc(t) { return String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }

  window.MDHScore = { newMatch, apply, avg, checkout, hint, mountScorer, esc, norm, formatLabel, currentMember, throwerName, legsNeeded };
})();
