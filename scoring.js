// MDH Live — X01 scoring engine (shared by Studio and Scorer phones)
(function () {
  const IMPOSSIBLE = new Set([163, 166, 169, 172, 173, 175, 176, 178, 179]);

  function newPlayer(name) {
    return { name, legs: 0, remaining: 501, darts: 0, scored: 0, last: null, n180: 0, n140: 0, n100: 0, hiOut: 0 };
  }

  function newMatch(opts = {}) {
    const game = +opts.game || 501;
    const s = {
      v: 1,
      title: opts.title || "",
      game,
      bestOf: +opts.bestOf || 5,
      players: [newPlayer(opts.p1 || "Player 1"), newPlayer(opts.p2 || "Player 2")],
      thrower: 0,
      legStarter: 0,
      leg: 1,
      winner: null,
      flash: null, // {text, at}
      history: []
    };
    s.players.forEach(p => (p.remaining = game));
    return s;
  }

  function snapshot(s) {
    const c = JSON.parse(JSON.stringify(s));
    c.history = [];
    return c;
  }

  // returns new state (mutates copy)
  function apply(state, action) {
    let s = JSON.parse(JSON.stringify(state));
    switch (action.t) {
      case "setup": {
        const n = newMatch(action);
        return n;
      }
      case "rename": {
        if (action.p1) s.players[0].name = action.p1;
        if (action.p2) s.players[1].name = action.p2;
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
        let v = Math.round(+action.v);
        if (!(v >= 0 && v <= 180) || IMPOSSIBLE.has(v)) return s;
        const before = snapshot(s);
        const p = s.players[s.thrower];
        const rem = p.remaining - v;
        p.darts += 3;
        if (action.bust || rem < 0 || rem === 1) {
          p.last = "BUST";
          s.flash = { text: "BUST", at: Date.now() };
        } else if (rem === 0) {
          if (action.dartsUsed) p.darts -= 3 - action.dartsUsed;
          p.scored += v;
          p.last = v;
          p.remaining = 0;
          p.hiOut = Math.max(p.hiOut, v);
          p.legs += 1;
          const need = Math.floor(s.bestOf / 2) + 1;
          if (p.legs >= need) {
            s.winner = s.thrower;
            s.flash = { text: `${p.name} WINS THE MATCH!`, at: Date.now() };
          } else {
            s.flash = { text: `GAME SHOT — ${v} checkout!`, at: Date.now() };
            s.leg += 1;
            s.legStarter = 1 - s.legStarter;
            s.players.forEach(pl => (pl.remaining = s.game));
            s.thrower = s.legStarter;
            s.history.push(before);
            trimHist(s);
            return s;
          }
        } else {
          p.remaining = rem;
          p.scored += v;
          p.last = v;
          if (v === 180) { p.n180++; s.flash = { text: "ONE HUNDRED AND EIGHTY!", at: Date.now() }; }
          else if (v >= 140) p.n140++;
          else if (v >= 100) p.n100++;
        }
        if (s.winner === null) s.thrower = 1 - s.thrower;
        s.history.push(before);
        trimHist(s);
        return s;
      }
      case "next": // swap thrower manually
        s.thrower = 1 - s.thrower;
        return s;
    }
    return s;
  }
  function trimHist(s) { if (s.history.length > 60) s.history.splice(0, s.history.length - 60); }

  function avg(p) { return p.darts ? ((p.scored / p.darts) * 3).toFixed(1) : "0.0"; }

  // ----- checkout suggestions -----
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
      if (!r) outer2: for (const a of singles) for (const d of doubles) if (a[1] + d[1] === n) { r = [a[0], d[0]]; break outer2; }
      if (!r) outer3: for (const a of singles) for (const b of singles) for (const d of doubles) if (a[1] + b[1] + d[1] === n) { r = [a[0], b[0], d[0]]; break outer3; }
    }
    return (cache[n] = r ? r.join(" ") : "");
  }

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
    const q = s => el.querySelector(s);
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
      const s = getState(); if (!s) return;
      q('[data-r="info"]').textContent = `${s.title ? s.title + " · " : ""}${s.game} · Best of ${s.bestOf} legs · Leg ${s.leg}`;
      s.players.forEach((p, i) => {
        const c = q(`[data-p="${i}"]`);
        c.classList.toggle("on", s.thrower === i && s.winner === null);
        c.innerHTML = `<div class="nm">${s.thrower === i && s.winner === null ? "🎯 " : ""}${esc(p.name)}</div>
          <div class="rem">${p.remaining}</div>
          <div class="co">${p.remaining <= 170 ? checkout(p.remaining) : ""}</div>
          <div class="meta">Legs <b>${p.legs}</b> · Avg ${avg(p)} · Last ${p.last ?? "–"}${p.n180 ? " · 180s " + p.n180 : ""}</div>`;
      });
      q('[data-r="entry"]').textContent = s.winner !== null ? `🏆 ${s.players[s.winner].name}` : (entry || "·");
    }
    return { render };
  }

  function setupDialog(s, send) {
    const dlg = document.getElementById("dlg"), body = document.getElementById("dlgBody");
    body.innerHTML = `<h3>Match setup</h3>
      <label class="fld">Title (shows on stream)<input name="title" value="${esc(s?.title || "")}" placeholder="CRDL Wk 5 · KB Snipers vs RBM"></label>
      <label class="fld">Player 1<input name="p1" value="${esc(s?.players[0].name || "Player 1")}"></label>
      <label class="fld">Player 2<input name="p2" value="${esc(s?.players[1].name || "Player 2")}"></label>
      <div class="row2"><label class="fld">Game<select name="game">${[501, 301, 701, 170].map(g => `<option ${s?.game == g ? "selected" : ""}>${g}</option>`).join("")}</select></label>
      <label class="fld">Best of (legs)<select name="bestOf">${[1, 3, 5, 7, 9, 11, 13].map(g => `<option ${s?.bestOf == g ? "selected" : ""}>${g}</option>`).join("")}</select></label></div>
      <div class="btns"><button value="rename">Rename only</button><button value="cancel">Cancel</button><button value="new" class="gold">New match</button></div>`;
    dlg.returnValue = "";
    dlg.showModal();
    dlg.onclose = () => {
      const f = Object.fromEntries(new FormData(body));
      if (dlg.returnValue === "new") send({ t: "setup", ...f });
      else if (dlg.returnValue === "rename") send({ t: "rename", p1: f.p1, p2: f.p2, title: f.title });
    };
  }

  function esc(t) { return String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }

  window.MDHScore = { newMatch, apply, avg, checkout, mountScorer, esc };
})();
