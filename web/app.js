/* Anumaan live dashboard — vanilla JS, no build step. */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const STATES = ["empty", "walking", "sitting", "cooking", "resting", "fallen"];
  const STATE_LABEL = { empty: "Room empty", walking: "Walking", sitting: "Sitting", cooking: "Cooking", resting: "Resting in bed", fallen: "Fallen" };
  const STATE_COLOR = { empty: "#64748b", walking: "#38bdf8", sitting: "#c084fc", cooking: "#f472b6", resting: "#818cf8", fallen: "#ef4444" };
  // Deeper shades for text on the light background (the bright ones stay for bars and charts).
  const STATE_TEXT_LIGHT = { empty: "#475569", walking: "#0369a1", sitting: "#7e22ce", cooking: "#be185d", resting: "#4338ca", fallen: "#dc2626" };
  const stateText = (st) => (document.documentElement.dataset.theme === "dark"
    ? (st === "empty" ? C.text : STATE_COLOR[st]) : STATE_TEXT_LIGHT[st]);
  const MODS = ["camera", "audio", "vibration", "ambient"];
  const MOD_LABEL = { camera: "Camera", audio: "Microphone", vibration: "Floor sensor", ambient: "Motion & air sensor" };
  // Colours come from the active theme's CSS tokens so canvas drawings follow light / night mode.
  let STATUS_COLOR = {}, OBS = "", INF = "", CRIT = "", C = {};
  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n) => cs.getPropertyValue(n).trim();
    OBS = g("--obs"); INF = g("--inf"); CRIT = g("--crit");
    STATUS_COLOR = { LIVE: g("--ok"), DEGRADED: g("--warn"), INCONSISTENT: g("--warn"), OFFLINE: g("--crit"), STUCK: g("--stuck"), RECOVERING: g("--info") };
    C = {
      floor: g("--room-floor"), grid: g("--room-grid"), furn: g("--room-furn"), furnStroke: g("--room-furn-stroke"),
      label: g("--room-label"), wall: g("--room-wall"), glyphBg: g("--glyph-bg"), truth: g("--truth"),
      track: g("--track"), muted: g("--muted"), dim: g("--dim"), text: g("--text"), panel: g("--panel"),
      obsBg: g("--obs-bg"), infBg: g("--inf-bg"), warn: g("--warn"),
    };
  }
  function rgba(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const ICON = {
    camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/></svg>',
    audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></svg>',
    vibration: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12h3l2-6 3 12 3-9 2 5 2-2h5"/></svg>',
    ambient: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/></svg>',
  };
  const FAULTS = {
    camera: [["offline", "Kill"], ["dark", "Dark"], ["frozen", "Freeze"], ["ok", "Restore"]],
    audio: [["offline", "Kill"], ["noisy", "Noise"], ["frozen", "Freeze"], ["drift", "Drift"], ["ok", "Restore"]],
    vibration: [["offline", "Kill"], ["noisy", "Noise"], ["frozen", "Freeze"], ["drift", "Drift"], ["ok", "Restore"]],
    ambient: [["offline", "Kill"], ["noisy", "Noise"], ["frozen", "Freeze"], ["drift", "Drift"], ["ok", "Restore"]],
  };
  const HIST = 240; // 2 minutes of 0.5 s ticks

  let ws = null, frame = null, paused = false, lastT = -1;
  let history = [], alerts = [], trail = [];
  let audit = [];
  const AUDIT_MAX = 2400; // 20 minutes of decisions
  const disp = { x: null, y: null, init: false };
  let evalLoaded = false;

  // ------------------------------------------------------------ sensor cards
  function buildSensorCards() {
    const root = $("#sensor-cards");
    root.innerHTML = MODS.map((m) => `
      <div class="scard" id="sc-${m}">
        <div class="scard-head">
          <div class="scard-icon">${ICON[m]}</div>
          <div class="scard-name">${MOD_LABEL[m]}</div>
          <span class="pill LIVE" id="pill-${m}">LIVE</span>
        </div>
        <div class="trust-row"><span>Trust</span><div class="trust-bar"><div class="trust-fill" id="trust-${m}" style="width:100%"></div></div><span class="trust-val" id="trustv-${m}">100%</span></div>
        <div class="readout"><span class="badge obs" id="prov-${m}">OBSERVED</span><span class="readout-val" id="read-${m}">—</span></div>
        <div class="reasons" id="why-${m}"></div>
        <canvas class="spark" id="spark-${m}" width="300" height="26"></canvas>
        <div class="faults" id="faults-${m}">
          ${FAULTS[m].map(([mode, label]) => `<button data-m="${m}" data-mode="${mode}" class="${mode === "ok" ? "restore" : ""}">${label}</button>`).join("")}
        </div>
      </div>`).join("");
    $$(".faults button", root).forEach((b) => b.addEventListener("click", () => send({ type: "fault", modality: b.dataset.m, mode: b.dataset.mode })));
    // Simple view: the same fault buttons, gathered in one "Break a sensor" menu
    const menu = $("#break-menu-body");
    menu.innerHTML = MODS.map((m) => `<div class="bmenu-row"><span>${MOD_LABEL[m]}</span>
      ${FAULTS[m].map(([mode, label]) => `<button data-m="${m}" data-mode="${mode}" class="${mode === "ok" ? "restore" : ""}">${label}</button>`).join("")}</div>`).join("");
    $$("button", menu).forEach((b) => b.addEventListener("click", () => {
      send({ type: "fault", modality: b.dataset.m, mode: b.dataset.mode });
      $("#break-menu").open = false;
    }));
  }

  const POSTURES = ["standing", "sitting", "lying"];
  function posture(f) { const v = [f.standing, f.sitting, f.lying]; return POSTURES[v.indexOf(Math.max(...v))]; }

  function readout(m, f, inferred, sd) {
    const pm = (k, scale) => (inferred && sd ? ` ±${(sd[k] * scale).toFixed(scale >= 10 ? 0 : 1)}` : "");
    if (m === "camera") {
      if (f.presence < 0.4) return "nobody in view";
      return `${posture(f)} · (${(f.x * 6).toFixed(1)}${pm("x", 6)}, ${(f.y * 5).toFixed(1)}${pm("y", 5)}) m`;
    }
    if (m === "audio") {
      const cues = [];
      if (f.impact > 0.5) cues.push("impact");
      if (f.appliance > 0.5) cues.push("appliance");
      if (f.footsteps > 0.45) cues.push("footsteps");
      if (f.speech > 0.5) cues.push("speech/TV");
      return `${Math.round(f.level * 90)}${pm("level", 90)} dB · ${cues.join(", ") || "quiet"}`;
    }
    if (m === "vibration") {
      const what = f.impact > 0.5 ? "IMPACT" : f.cadence > 0.4 ? "gait" : f.energy > 0.12 ? "activity" : "still";
      return `energy ${f.energy.toFixed(2)}${pm("energy", 1)} · ${what}`;
    }
    return `CO₂ ${Math.round(f.co2 * 800 + 400)} ppm · ${(f.temp * 15 + 18).toFixed(1)}°C · ${f.motion > 0.5 ? "motion" : "still"}`;
  }

  const PROV_EXPERT = {
    observed: ["obs", "OBSERVED"], observed_low_trust: ["low", "LOW TRUST"],
    inferred: ["inf", "INFERRED"], unavailable: ["na", "UNAVAILABLE"],
  };
  const PROV_SIMPLE = {
    observed: ["obs", "MEASURED"], observed_low_trust: ["low", "UNRELIABLE"],
    inferred: ["inf", "ESTIMATED"], unavailable: ["na", "NO DATA"],
  };
  const simpleView = () => document.body.classList.contains("view-simple");
  const PROV = new Proxy({}, { get: (_, k) => (simpleView() ? PROV_SIMPLE : PROV_EXPERT)[k] });

  function updateSensors(fr) {
    for (const m of MODS) {
      const s = fr.sensors[m];
      const card = $(`#sc-${m}`);
      card.className = `scard st-${s.status}`;
      const pill = $(`#pill-${m}`);
      pill.className = `pill ${s.status}`;
      pill.textContent = s.status + (s.outage_s ? ` ${Math.round(s.outage_s)}s` : "");
      const tr = Math.round(s.trust * 100);
      const fill = $(`#trust-${m}`);
      fill.style.width = `${tr}%`;
      fill.style.background = s.trust >= 0.6 ? OBS : s.trust > 0.25 ? C.warn : CRIT;
      $(`#trustv-${m}`).textContent = `${tr}%`;
      const [cls, label] = PROV[s.provenance];
      const pb = $(`#prov-${m}`);
      pb.className = `badge ${cls}`;
      pb.textContent = label;
      const rv = $(`#read-${m}`);
      if (s.provenance === "inferred" && s.inferred) {
        rv.textContent = "≈ " + readout(m, s.inferred.mean, true, s.inferred.sigma);
        rv.className = "readout-val inf";
      } else if (s.observed) {
        rv.textContent = readout(m, s.observed, false);
        rv.className = "readout-val";
      } else {
        rv.textContent = "no data";
        rv.className = "readout-val";
      }
      $(`#why-${m}`).textContent = s.reasons.join(" · ");
      const mode = fr.faults[m];
      $$(`button[data-m="${m}"][data-mode]`).forEach((b) => b.classList.toggle("active", b.dataset.mode === mode && mode !== "ok"));
      drawSpark(m);
    }
  }

  function drawSpark(m) {
    const c = $(`#spark-${m}`);
    const { ctx, w, h } = fit(c, 26 / 300, true);
    ctx.clearRect(0, 0, w, h);
    const n = Math.min(history.length, 120);
    if (n < 2) return;
    const hs = history.slice(-n);
    const dx = w / 119;
    hs.forEach((f, i) => {
      const st = f.status[m];
      if (st !== "LIVE") {
        ctx.fillStyle = rgba(STATUS_COLOR[st], 0.2);
        ctx.fillRect(w - (n - 1 - i) * dx - dx / 2, 0, dx + 0.5, h);
      }
    });
    ctx.beginPath();
    hs.forEach((f, i) => {
      const x = w - (n - 1 - i) * dx, y = h - 2 - f.trust[m] * (h - 4);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = OBS;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // ------------------------------------------------------------ canvas utils
  function fit(canvas, aspect, fixedH, minH = 0) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || canvas.width;
    const h = fixedH ? canvas.clientHeight || Math.round(w * aspect) : Math.max(minH, Math.round(w * aspect));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (!fixedH) canvas.style.height = h + "px";
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ------------------------------------------------------------ room map
  // A top-down floor plan of the studio flat. Furniture, floors and ambience are decoration; everything
  // about the resident (pose, position, seen vs estimated) comes from Anumaan's output, never from ground truth.
  const ROOM_PAL = {
    light: {
      wood: "#efe6d6", plank: "rgba(120, 92, 60, .10)", tile: "#eef2f5", tileLine: "rgba(100, 116, 139, .16)",
      carpet: "#ece8f3", rug: "#e3ede6", rugEdge: "#c9dccf", wall: "#475569", wallIn: "#64748b",
      wood2: "#d9c6a8", furn: "#ffffff", furnLine: "#cbd5e1", fabric: "#c7d7f2", fabric2: "#a9c0ea",
      sofa: "#d6cbe6", sofa2: "#bfaedb", counter: "#e2e8f0", steel: "#cbd5e1", burner: "#94a3b8",
      leaf: "#7fb38f", leaf2: "#5d9a70", label: "rgba(71, 85, 105, .55)", tv: "#1f2937", shadow: "rgba(15, 23, 42, .10)",
      night: "rgba(15, 23, 60, .42)", skin: "#f1c9a5",
    },
    dark: {
      wood: "#1d2233", plank: "rgba(255, 255, 255, .04)", tile: "#1a2236", tileLine: "rgba(148, 163, 184, .10)",
      carpet: "#1f1e33", rug: "#18282a", rugEdge: "#24403f", wall: "#94a3b8", wallIn: "#64748b",
      wood2: "#3a3326", furn: "#26304a", furnLine: "#3b4a6e", fabric: "#2b3d66", fabric2: "#3a5288",
      sofa: "#3a3158", sofa2: "#4b3f73", counter: "#2a3550", steel: "#3b4a6e", burner: "#64748b",
      leaf: "#3f7a55", leaf2: "#55966b", label: "rgba(148, 163, 184, .55)", tv: "#0b0f19", shadow: "rgba(0, 0, 0, .35)",
      night: "rgba(0, 0, 10, .45)", skin: "#d9b08c",
    },
  };
  const VIB_PADS = [[0.5, 3.0], [5.5, 3.2], [3.0, 4.7], [2.6, 1.7]];
  let fx = [];                      // short-lived effects: floor ripples, impact shockwaves, sound pulses
  let fxLastT = -1, lastStepFx = 0, lastSoundFx = 0;
  const heading = { a: Math.PI / 2, px: null, py: null, speed: 0 };

  // Turn each new frame's sensor readings into visible effects (only for sensors Anumaan is actually using).
  function spawnFx(fr, now) {
    if (!fr || fr.t === fxLastT) return;
    fxLastT = fr.t;
    const st = fr.sensors, pos = fr.position;
    const at = { x: disp.init ? disp.x : pos.x_m, y: disp.init ? disp.y : pos.y_m };
    const vib = st.vibration.provenance === "observed" && st.vibration.observed;
    const aud = st.audio.provenance === "observed" && st.audio.observed;
    if (vib && vib.impact > 0.5) fx.push({ kind: "shock", x: at.x, y: at.y, t0: now, dur: 1600 });
    else if (vib && vib.cadence > 0.4 && now - lastStepFx > 520) {
      lastStepFx = now;
      fx.push({ kind: "step", x: at.x, y: at.y, t0: now, dur: 900 });
    }
    if (aud && (aud.impact > 0.5 || aud.speech > 0.5 || aud.appliance > 0.5 || aud.footsteps > 0.45) && now - lastSoundFx > 700) {
      lastSoundFx = now;
      fx.push({ kind: "sound", t0: now, dur: 1200, big: aud.impact > 0.5 });
    }
    if (fx.length > 40) fx = fx.slice(-40);
  }

  function drawRoom(now) {
    const c = $("#room");
    const { ctx, w, h } = fit(c, 5 / 6);
    const k = w / 6; // px per metre
    const P = (x, y) => [x * k, y * k];
    const dark = document.documentElement.dataset.theme === "dark";
    const R = dark ? ROOM_PAL.dark : ROOM_PAL.light;
    const fr = frame;
    ctx.clearRect(0, 0, w, h);

    // ---- floors: wood everywhere, tiles in the kitchen, carpet by the bed, a rug in the living area
    ctx.fillStyle = R.wood; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = R.plank; ctx.lineWidth = 1;
    for (let y = 0.22, row = 0; y < 5; y += 0.22, row++) {
      ctx.beginPath(); ctx.moveTo(0, y * k); ctx.lineTo(w, y * k); ctx.stroke();
      for (let x = (row % 2) * 0.6; x < 6; x += 1.2) { ctx.beginPath(); ctx.moveTo(x * k, (y - 0.22) * k); ctx.lineTo(x * k, y * k); ctx.stroke(); }
    }
    ctx.fillStyle = R.tile; ctx.fillRect(3.85 * k, 0, 2.15 * k, 1.55 * k);
    ctx.strokeStyle = R.tileLine;
    for (let x = 3.85; x <= 6; x += 0.36) { ctx.beginPath(); ctx.moveTo(x * k, 0); ctx.lineTo(x * k, 1.55 * k); ctx.stroke(); }
    for (let y = 0; y <= 1.55; y += 0.36) { ctx.beginPath(); ctx.moveTo(3.85 * k, y * k); ctx.lineTo(6 * k, y * k); ctx.stroke(); }
    rr(ctx, 0.1 * k, 0.08 * k, 2.15 * k, 2.35 * k, 10); ctx.fillStyle = R.carpet; ctx.fill();
    rr(ctx, 0.45 * k, 3.05 * k, 2.0 * k, 0.95 * k, 12); ctx.fillStyle = R.rug; ctx.fill();
    ctx.setLineDash([2, 4]); ctx.strokeStyle = R.rugEdge; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);

    // ---- furniture
    const shadowed = (draw) => { ctx.save(); ctx.shadowColor = R.shadow; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3; draw(); ctx.restore(); };
    const box = (x, y, bw, bh, r, fill, line = R.furnLine) => { rr(ctx, x * k, y * k, bw * k, bh * k, r); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = line; ctx.lineWidth = 1.2; ctx.stroke(); };
    // bed with pillows and a folded blanket
    shadowed(() => box(0.26, 0.15, 1.4, 1.9, 10, R.wood2, R.wood2));
    box(0.32, 0.22, 1.28, 1.76, 8, R.furn);
    box(0.4, 0.3, 0.52, 0.3, 8, R.furn); box(0.98, 0.3, 0.52, 0.3, 8, R.furn);
    box(0.32, 0.8, 1.28, 1.18, 8, R.fabric, R.fabric2);
    ctx.strokeStyle = R.fabric2; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0.36 * k, 0.98 * k); ctx.lineTo(1.56 * k, 0.98 * k); ctx.stroke();
    // bedside table + lamp
    shadowed(() => box(1.78, 0.2, 0.36, 0.36, 6, R.wood2, R.wood2));
    ctx.beginPath(); ctx.arc(1.96 * k, 0.38 * k, 0.09 * k, 0, Math.PI * 2); ctx.fillStyle = "#fde68a"; ctx.fill();
    // sofa: back along the wall, two arms, three cushions
    shadowed(() => box(0.3, 4.12, 1.8, 0.7, 12, R.sofa2, R.sofa2));
    box(0.3, 4.6, 1.8, 0.22, 8, R.sofa2, R.sofa2);
    for (let i = 0; i < 3; i++) box(0.48 + i * 0.49, 4.2, 0.45, 0.42, 8, R.sofa, R.sofa2);
    box(0.3, 4.12, 0.16, 0.7, 6, R.sofa2, R.sofa2); box(1.94, 4.12, 0.16, 0.7, 6, R.sofa2, R.sofa2);
    // TV unit facing the sofa
    shadowed(() => box(0.55, 2.62, 1.3, 0.16, 4, R.wood2, R.wood2));
    box(0.7, 2.64, 1.0, 0.07, 2, R.tv, R.tv);
    // kitchen counter: stove with four burners and a sink
    shadowed(() => box(4.15, 0.1, 1.75, 0.55, 6, R.counter, R.steel));
    const cooking = fr && fr.position.present >= 0.5 && fr.situation.state === "cooking";
    [[4.4, 0.25], [4.68, 0.25], [4.4, 0.5], [4.68, 0.5]].forEach(([x, y], i) => {
      ctx.beginPath(); ctx.arc(x * k, y * k, 0.09 * k, 0, Math.PI * 2);
      ctx.strokeStyle = R.burner; ctx.lineWidth = 2; ctx.stroke();
      if (cooking && i < 2) { ctx.fillStyle = rgba("#f97316", 0.35 + 0.15 * Math.sin(now / 200 + i)); ctx.fill(); }
    });
    box(5.15, 0.2, 0.55, 0.36, 8, R.steel, R.steel);
    ctx.beginPath(); ctx.arc(5.42 * k, 0.22 * k, 0.03 * k, 0, Math.PI * 2); ctx.fillStyle = R.burner; ctx.fill();
    // dining table with four chairs
    [[0, -0.62], [0, 0.62], [-0.62, 0], [0.62, 0]].forEach(([dx, dy]) => shadowed(() => box(3.72 + dx - 0.15, 3.1 + dy - 0.15, 0.3, 0.3, 7, R.wood2, R.wood2)));
    shadowed(() => { ctx.beginPath(); ctx.arc(3.72 * k, 3.1 * k, 0.42 * k, 0, Math.PI * 2); ctx.fillStyle = R.furn; ctx.fill(); ctx.strokeStyle = R.furnLine; ctx.stroke(); });
    // plants
    const plant = (x, y, r) => {
      ctx.beginPath(); ctx.arc(x * k, y * k, r * k, 0, Math.PI * 2); ctx.fillStyle = R.wood2; ctx.fill();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath(); ctx.ellipse((x + Math.cos(a) * r * 0.8) * k, (y + Math.sin(a) * r * 0.8) * k, r * 0.75 * k, r * 0.35 * k, a, 0, Math.PI * 2);
        ctx.fillStyle = i % 2 ? R.leaf : R.leaf2; ctx.fill();
      }
    };
    plant(5.62, 3.55, 0.16); plant(3.62, 0.3, 0.13);

    // ---- walls with a doorway, and the door swung open
    const t = 0.1;
    ctx.fillStyle = R.wall;
    ctx.fillRect(0, 0, w, t * k); ctx.fillRect(0, h - t * k, w, t * k); ctx.fillRect(0, 0, t * k, h);
    ctx.fillRect(w - t * k, 0, t * k, 4.1 * k); ctx.fillRect(w - t * k, 4.9 * k, t * k, h - 4.9 * k);
    ctx.strokeStyle = R.wallIn; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(5.9 * k, 4.1 * k); ctx.lineTo(5.15 * k, 4.1 * k); ctx.stroke();
    ctx.setLineDash([3, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(5.9 * k, 4.1 * k, 0.75 * k, Math.PI / 2, Math.PI); ctx.stroke(); ctx.setLineDash([]);

    // ---- area labels and scale
    ctx.fillStyle = R.label; ctx.font = `700 ${Math.max(9, k * 0.085)}px Inter, sans-serif`; ctx.textAlign = "left";
    ctx.fillText("BEDROOM", 0.32 * k, 2.32 * k);
    ctx.fillText("KITCHEN", 3.98 * k, 1.42 * k);
    ctx.fillText("LIVING", 2.62 * k, 4.62 * k);
    ctx.fillText("DINING", 4.25 * k, 3.75 * k);
    ctx.textAlign = "right"; ctx.fillText("DOOR", 5.84 * k, 4.62 * k);
    const sx = 4.3 * k, sy = 4.82 * k;
    ctx.strokeStyle = R.label; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(sx - 1 * k, sy); ctx.lineTo(sx, sy); ctx.moveTo(sx - 1 * k, sy - 4); ctx.lineTo(sx - 1 * k, sy + 4); ctx.moveTo(sx, sy - 4); ctx.lineTo(sx, sy + 4); ctx.stroke();
    ctx.textAlign = "center"; ctx.fillText("1 m", sx - 0.5 * k, sy - 6);

    if (!fr) return;
    const st = fr.sensors;

    // ---- ambience: TV glow, lights off
    if (fr.truth && fr.truth.tv) {
      const g = ctx.createRadialGradient(1.2 * k, 2.75 * k, 4, 1.2 * k, 3.4 * k, 1.4 * k);
      const a = 0.22 + 0.08 * Math.sin(now / 90) + 0.05 * Math.sin(now / 37);
      g.addColorStop(0, rgba("#60a5fa", a)); g.addColorStop(1, rgba("#60a5fa", 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(0.7 * k, 2.72 * k); ctx.lineTo(1.7 * k, 2.72 * k); ctx.lineTo(2.6 * k, 4.2 * k); ctx.lineTo(-0.2 * k, 4.2 * k); ctx.closePath(); ctx.fill();
    }
    const lightsOff = fr.faults && fr.faults.camera === "dark";
    if (lightsOff) {
      ctx.fillStyle = R.night; ctx.fillRect(0, 0, w, h);
      rr(ctx, 0.2 * k, 0.18 * k, 1.1 * k, 0.3 * k, 8); ctx.fillStyle = "rgba(15, 23, 42, .75)"; ctx.fill();
      ctx.fillStyle = "#e2e8f0"; ctx.font = `700 ${Math.max(10, k * 0.09)}px Inter, sans-serif`; ctx.textAlign = "left";
      ctx.fillText("☾ Lights off", 0.3 * k, 0.38 * k);
    }

    // ---- camera: view cone (static when dark, gone when off)
    const camS = st.camera.status;
    const [cx, cy] = P(3, 0.14);
    if (camS !== "OFFLINE") {
      const base = camS === "LIVE" ? OBS : camS === "STUCK" ? STATUS_COLOR.STUCK : STATUS_COLOR.DEGRADED;
      const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, 5.2 * k);
      g.addColorStop(0, rgba(base, camS === "LIVE" ? 0.16 : 0.1)); g.addColorStop(1, rgba(base, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(-0.5 * k, 5 * k); ctx.lineTo(6.5 * k, 5 * k); ctx.closePath(); ctx.fill();
      if (lightsOff || camS === "DEGRADED") {          // snow: the camera sees only noise
        ctx.save(); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(-0.5 * k, 5 * k); ctx.lineTo(6.5 * k, 5 * k); ctx.closePath(); ctx.clip();
        ctx.fillStyle = "rgba(226, 232, 240, .35)";
        for (let i = 0; i < 140; i++) ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
        ctx.restore();
      }
    }
    // ---- sound waves from the microphone, wisps from the motion & air sensor
    const [mx, my] = P(0.14, 3.02), [ax, ay] = P(5.86, 2.1);
    const audS = st.audio.status;
    fx.forEach((e) => {
      if (e.kind !== "sound") return;
      const p = (now - e.t0) / e.dur;
      if (p < 0 || p > 1) return;
      for (let i = 0; i < 3; i++) {
        const q = p - i * 0.18;
        if (q < 0 || q > 1) continue;
        ctx.beginPath(); ctx.arc(mx, my, (0.15 + q * (e.big ? 1.3 : 0.7)) * k, -Math.PI / 3, Math.PI / 3);
        ctx.strokeStyle = rgba(e.big ? CRIT : OBS, (1 - q) * 0.7); ctx.lineWidth = e.big ? 3 : 2; ctx.stroke();
      }
    });
    if (audS === "DEGRADED" || audS === "INCONSISTENT") {        // crackling: jagged lines
      ctx.strokeStyle = rgba(STATUS_COLOR.DEGRADED, 0.8); ctx.lineWidth = 2;
      for (let j = 0; j < 2; j++) {
        ctx.beginPath();
        for (let i = 0; i <= 8; i++) {
          const x = mx + 14 + i * 0.07 * k, y = my - 10 + j * 20 + (Math.random() - 0.5) * 14;
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
    }
    const amb = st.ambient.provenance === "observed" && st.ambient.observed;
    if (amb && (amb.motion > 0.5 || cooking)) {
      ctx.strokeStyle = rgba(STATUS_COLOR.LIVE, 0.45); ctx.lineWidth = 1.5;
      for (let i = 0; i < 3; i++) {
        const ph = ((now / 1400 + i / 3) % 1);
        ctx.beginPath();
        for (let s = 0; s <= 10; s++) {
          const x = ax - 14 - s * 3 - ph * 18, y = ay - 6 + i * 8 + Math.sin(s * 0.9 + now / 300) * 3;
          s ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
    }
    // ---- steam from the stove
    if (cooking) {
      ctx.strokeStyle = dark ? "rgba(226, 232, 240, .35)" : "rgba(100, 116, 139, .35)"; ctx.lineWidth = 2;
      [4.4, 4.68].forEach((x, i) => {
        for (let j = 0; j < 2; j++) {
          const ph = ((now / 1800 + j / 2 + i * 0.3) % 1);
          ctx.globalAlpha = 1 - ph;
          ctx.beginPath();
          for (let s = 0; s <= 8; s++) {
            const yy = (0.62 + ph * 0.5 + s * 0.05) * k, xx = x * k + Math.sin(s * 0.8 + now / 250 + j) * 5;
            s ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy);
          }
          ctx.stroke();
        }
      });
      ctx.globalAlpha = 1;
    }

    // ---- floor sensor pads, footstep ripples and impact shockwaves
    const vs = st.vibration.status;
    const shockOn = fx.some((e) => e.kind === "shock" && now - e.t0 < e.dur);
    VIB_PADS.forEach(([x, y]) => {
      const [px, py] = P(x, y);
      rr(ctx, px - 7, py - 7, 14, 14, 3);
      ctx.fillStyle = shockOn ? rgba(CRIT, 0.85) : rgba(STATUS_COLOR[vs], 0.75); ctx.fill();
      if (vs === "OFFLINE" || vs === "STUCK") {
        ctx.strokeStyle = C.panel; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(px - 3, py - 3); ctx.lineTo(px + 3, py + 3); ctx.moveTo(px + 3, py - 3); ctx.lineTo(px - 3, py + 3); ctx.stroke();
      }
    });
    fx = fx.filter((e) => now - e.t0 < e.dur);
    fx.forEach((e) => {
      const p = (now - e.t0) / e.dur;
      if (e.kind === "step") {
        ctx.beginPath(); ctx.arc(e.x * k, e.y * k, (0.08 + p * 0.35) * k, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(STATUS_COLOR.LIVE, (1 - p) * 0.5); ctx.lineWidth = 1.5; ctx.stroke();
      } else if (e.kind === "shock") {
        for (let i = 0; i < 3; i++) {
          const q = p - i * 0.12;
          if (q < 0) continue;
          ctx.beginPath(); ctx.arc(e.x * k, e.y * k, (0.15 + q * 3.2) * k, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(CRIT, Math.max(0, 1 - q) * 0.8); ctx.lineWidth = 4 - i; ctx.stroke();
        }
      }
    });

    // ---- sensor icons
    const badge = (m, x, y, label, drawIcon) => {
      const s = st[m].status, col = STATUS_COLOR[s];
      ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2);
      ctx.fillStyle = C.glyphBg; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = col; ctx.stroke();
      ctx.save(); ctx.translate(x, y); ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.8; drawIcon(); ctx.restore();
      if (s === "OFFLINE" || s === "STUCK") {
        ctx.beginPath(); ctx.arc(x + 10, y - 10, 7, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.moveTo(x + 7, y - 13); ctx.lineTo(x + 13, y - 7); ctx.moveTo(x + 13, y - 13); ctx.lineTo(x + 7, y - 7); ctx.stroke();
      }
      ctx.font = "700 11px Inter, sans-serif";
      ctx.textAlign = x < 60 ? "left" : x > w - 60 ? "right" : "center";
      const text = s === "LIVE" ? label : `${label} · ${s.toLowerCase()}`;
      const lx = x < 60 ? x - 4 : x > w - 60 ? x + 4 : x;
      ctx.lineJoin = "round"; ctx.lineWidth = 4; ctx.strokeStyle = lightsOff ? "rgba(15, 23, 42, .85)" : R.wood; ctx.strokeText(text, lx, y + 28);   // halo keeps it readable
      ctx.fillStyle = s === "LIVE" ? C.muted : col; ctx.fillText(text, lx, y + 28);
    };
    badge("camera", cx, cy + 2, "camera", () => {
      rr(ctx, -7, -5, 14, 10, 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 2.6, 0, Math.PI * 2); ctx.fill();
    });
    badge("audio", mx, my, "mic", () => {
      rr(ctx, -3, -7, 6, 10, 3); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 5.5, 0.15 * Math.PI, 0.85 * Math.PI); ctx.moveTo(0, 5.5); ctx.lineTo(0, 8); ctx.stroke();
    });
    badge("ambient", ax, ay, "air", () => {
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(-6, -4 + i * 4); ctx.quadraticCurveTo(0, -7 + i * 4, 6, -4 + i * 4); ctx.stroke(); }
    });

    // ---- trail (Anumaan's recent position estimates)
    trail.forEach((p, i) => {
      const a = (i / trail.length) * 0.35;
      ctx.beginPath(); ctx.arc(p.x * k, p.y * k, 2, 0, Math.PI * 2);
      ctx.fillStyle = rgba(p.prov === "observed" ? OBS : INF, a); ctx.fill();
    });

    const pos = fr.position;
    const present = pos.present >= 0.5;
    // truth marker (Expert view only)
    if (document.body.classList.contains("show-truth") && fr.truth.state !== "empty") {
      const [tx, ty] = P(fr.truth.x_m, fr.truth.y_m);
      if (present && pos.provenance === "inferred" && disp.init) {
        ctx.setLineDash([3, 4]); ctx.strokeStyle = rgba(C.truth, 0.5); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(disp.x * k, disp.y * k); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = C.truth; ctx.fillRect(-5, -5, 10, 10); ctx.restore();
      ctx.fillStyle = C.text; ctx.font = "600 10px Inter, sans-serif"; ctx.textAlign = "center";
      ctx.fillText("truth", tx, ty - 10);
    }
    if (!present) {
      rr(ctx, 2.1 * k, 2.25 * k, 1.8 * k, 0.5 * k, 12); ctx.fillStyle = rgba(C.panel, 0.85); ctx.fill();
      ctx.fillStyle = C.muted; ctx.font = `700 ${Math.max(12, k * 0.13)}px Inter, sans-serif`; ctx.textAlign = "center";
      ctx.fillText(`Nobody home · ${Math.round((1 - pos.present) * 100)}%`, 3 * k, 2.55 * k);
      return;
    }
    if (!disp.init) return;
    const px = disp.x * k, py = disp.y * k;
    const inferred = pos.provenance === "inferred";
    const state = fr.situation.state;
    const fallen = state === "fallen" || fr.fall_alert.active;

    // uncertainty cloud around an estimated position
    if (inferred) {
      const rx = Math.max(1.645 * pos.sx_m * k, 14), ry = Math.max(1.645 * pos.sy_m * k, 14);
      const g = ctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
      g.addColorStop(0, rgba(INF, 0.22)); g.addColorStop(1, rgba(INF, 0.04));
      ctx.beginPath(); ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = g; ctx.fill();
      ctx.setLineDash([6, 5]); ctx.strokeStyle = rgba(INF, 0.8); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    }
    if (fr.fall_alert.active) {
      const r = (0.42 + 0.12 * (0.5 + 0.5 * Math.sin(now / 180))) * k;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(CRIT, 0.85); ctx.lineWidth = 3; ctx.stroke();
    }
    drawPerson(ctx, px, py, k, { state, fallen, ghost: inferred, now, R });

    // seen / estimated tag
    const tag = inferred ? `ESTIMATED ±${(1.645 * (pos.sx_m + pos.sy_m) / 2).toFixed(1)} m` : "SEEN ON CAMERA";
    const col = inferred ? INF : OBS;
    ctx.font = "800 10px Inter, sans-serif";
    const tw = ctx.measureText(tag).width + 12;
    const off = 0.5 * k;
    const tx0 = Math.min(Math.max(px - tw / 2, 4), w - tw - 4), ty0 = py + off + 18 > h - 8 ? py - off - 18 : py + off;
    rr(ctx, tx0, ty0, tw, 18, 5);
    ctx.fillStyle = inferred ? C.infBg : C.obsBg; ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 1; if (inferred) ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.textAlign = "left"; ctx.fillText(tag, tx0 + 6, ty0 + 12.5);
  }

  // Top-down figure: shoulders, head, arms, feet. Pose follows Anumaan's situation estimate.
  // Seen on camera = solid; estimated = translucent "ghost" with a dashed outline; fallen = red.
  function drawPerson(ctx, x, y, k, o) {
    const { state, fallen, ghost, now, R } = o;
    const base = fallen ? CRIT : ghost ? INF : OBS;
    const fill = ghost ? rgba(base, 0.28) : base;
    const line = ghost ? base : (document.documentElement.dataset.theme === "dark" ? "#0b1220" : "#ffffff");
    const head = ghost ? rgba(R.skin, 0.55) : R.skin;
    const s = k * 0.85;   // body scale (metres -> px), a touch smaller than life for clarity
    ctx.save(); ctx.translate(x, y);
    ctx.lineWidth = 2;
    if (ghost) ctx.setLineDash([4, 3]);
    const shape = (draw, f, l) => { ctx.beginPath(); draw(); ctx.fillStyle = f; ctx.fill(); ctx.strokeStyle = l; ctx.stroke(); };
    if (fallen || state === "resting") {
      // lying: on the bed lengthwise, or sprawled on the floor at an angle
      ctx.rotate(fallen ? 0.55 : Math.PI / 2);
      if (!ghost) { ctx.shadowColor = R.shadow; ctx.shadowBlur = 8; }
      if (fallen) {   // splayed arms and legs
        ctx.strokeStyle = base; ctx.lineWidth = 0.07 * s; ctx.lineCap = "round"; ctx.setLineDash([]);
        ctx.globalAlpha = ghost ? 0.5 : 1;
        ctx.beginPath(); ctx.moveTo(-0.2 * s, -0.08 * s); ctx.lineTo(-0.38 * s, -0.3 * s);
        ctx.moveTo(-0.2 * s, 0.08 * s); ctx.lineTo(-0.1 * s, 0.32 * s);
        ctx.moveTo(0.2 * s, -0.05 * s); ctx.lineTo(0.48 * s, -0.16 * s);
        ctx.moveTo(0.2 * s, 0.05 * s); ctx.lineTo(0.46 * s, 0.14 * s); ctx.stroke();
        ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.lineCap = "butt"; if (ghost) ctx.setLineDash([4, 3]);
      }
      shape(() => rr(ctx, -0.32 * s, -0.12 * s, 0.62 * s, 0.24 * s, 0.11 * s), fill, line);
      ctx.shadowBlur = 0;
      shape(() => ctx.arc(-0.42 * s, 0, 0.1 * s, 0, Math.PI * 2), head, line);
    } else {
      const onSofa = state === "sitting" && x < 2.4 * k && y > 3.7 * k;
      ctx.rotate((onSofa ? -Math.PI / 2 : heading.a) - Math.PI / 2);     // figure faces +y in its own frame
      const walking = state === "walking" && heading.speed > 0.05;
      const swing = walking ? Math.sin(now / 140) : 0;
      if (state === "sitting") {    // legs stretched forward from the seat
        shape(() => rr(ctx, -0.13 * s, 0.02 * s, 0.1 * s, 0.3 * s, 0.05 * s), fill, line);
        shape(() => rr(ctx, 0.03 * s, 0.02 * s, 0.1 * s, 0.3 * s, 0.05 * s), fill, line);
      } else {                      // feet stepping
        shape(() => {
          ctx.ellipse(-0.08 * s, 0.1 * s * swing, 0.05 * s, 0.08 * s, 0, 0, Math.PI * 2);
          ctx.moveTo(0.13 * s, -0.1 * s * swing);
          ctx.ellipse(0.08 * s, -0.1 * s * swing, 0.05 * s, 0.08 * s, 0, 0, Math.PI * 2);
        }, fill, line);
      }
      // arms (swing opposite to the feet)
      shape(() => {
        ctx.ellipse(-0.24 * s, -0.06 * s * swing, 0.05 * s, 0.1 * s, 0, 0, Math.PI * 2);
        ctx.moveTo(0.29 * s, 0.06 * s * swing);
        ctx.ellipse(0.24 * s, 0.06 * s * swing, 0.05 * s, 0.1 * s, 0, 0, Math.PI * 2);
      }, fill, line);
      if (!ghost) { ctx.shadowColor = R.shadow; ctx.shadowBlur = 8; }
      shape(() => ctx.ellipse(0, 0, 0.22 * s, 0.12 * s, 0, 0, Math.PI * 2), fill, line);   // shoulders
      ctx.shadowBlur = 0;
      shape(() => ctx.arc(0, 0.02 * s, 0.1 * s, 0, Math.PI * 2), head, line);              // head
    }
    ctx.restore();
  }

  let lastNow = 0;
  function animate(now) {
    const dt = Math.min((now - lastNow) / 1000, 1);
    lastNow = now;
    if (frame && frame.position) {
      const tx = frame.position.x_m, ty = frame.position.y_m;
      if (!disp.init) { disp.x = tx; disp.y = ty; disp.init = true; }
      const a = 1 - Math.exp(-dt / 0.18); // time-based easing: catches up even if frames are throttled
      disp.x += (tx - disp.x) * a;
      disp.y += (ty - disp.y) * a;
      // facing direction for the figure: follow movement, keep the last heading when still
      if (heading.px != null && dt > 0) {
        const vx = (disp.x - heading.px) / dt, vy = (disp.y - heading.py) / dt;
        heading.speed = Math.hypot(vx, vy);
        if (heading.speed > 0.08) {
          const target = Math.atan2(vy, vx);
          let d = target - heading.a;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          heading.a += d * Math.min(1, dt * 8);
        }
      }
      heading.px = disp.x; heading.py = disp.y;
    }
    drawRoom(now);
    requestAnimationFrame(animate);
  }

  // ------------------------------------------------------------ situation
  function buildProbBars() {
    $("#prob-bars").innerHTML = STATES.map((s) => `
      <div class="pb" id="pb-${s}"><span>${STATE_LABEL[s]}</span><div class="pb-track"><div class="pb-fill" style="background:${STATE_COLOR[s]};width:0"></div></div><span class="pb-val">0%</span></div>`).join("");
    $("#state-legend").innerHTML = STATES.map((s) => `<span><i class="dot" style="background:${STATE_COLOR[s]}"></i>${STATE_LABEL[s]}</span>`).join("");
  }

  function updateSituation(fr) {
    const s = fr.situation;
    $("#sit-label").textContent = s.label;
    $("#sit-label").style.color = stateText(s.state);
    $("#sit-conf").textContent = pctUI(s.confidence);
    const b = $("#sit-basis");
    const blind = fr.coverage && fr.coverage.blind;
    b.className = `badge ${blind ? "na" : s.basis === "observed" ? "obs" : "inf"}`;
    b.textContent = blind ? `NO SENSOR COVERAGE · ${Math.floor(fr.coverage.blind_s)}s`
      : s.basis === "observed" ? (simpleView() ? "SEEN ON CAMERA" : "OBSERVED · camera-confirmed") : (simpleView() ? "ESTIMATED" : "INFERRED");
    for (const st of STATES) {
      const row = $(`#pb-${st}`);
      const p = s.probs[st];
      row.classList.toggle("top", st === s.state);
      row.querySelector(".pb-fill").style.width = `${(p * 100).toFixed(1)}%`;
      row.querySelector(".pb-val").textContent = pctUI(p);
    }
    $("#uncert-fill").style.width = `${Math.round(s.uncertainty * 100)}%`;
    $("#uncert-val").textContent = s.uncertainty.toFixed(2);
    const ex = $("#explain");
    ex.textContent = s.explanation;
    ex.className = "explain" + (s.basis === "observed" ? "" : " inferred");
    $("#evidence").innerHTML = s.evidence.map((e) => `
      <div class="ev ${e.trust < 0.05 ? "off" : ""}">
        <span class="ev-name">${MOD_LABEL[e.modality]}${e.top ? ` → <span style="color:${stateText(e.top)}">${STATE_LABEL[e.top]}</span>` : ""}</span>
        <span class="ev-trust">weight ${Math.round(e.trust * 100)}%</span>
        <span class="ev-cues">${e.cues.join(" · ")}</span>
      </div>`).join("");
    $("#truth-state").textContent = fr.truth.label;
    $("#truth-state").style.color = stateText(fr.truth.state);
  }

  function updateFallBanner(fr) {
    const fb = $("#fall-banner");
    if (!fr.fall_alert.active) { fb.classList.add("hidden"); return; }
    fb.classList.remove("hidden");
    const inferred = fr.fall_alert.basis !== "observed";
    $("#fall-title").textContent = inferred ? "FALL SUSPECTED" : "FALL CONFIRMED";
    $("#fall-sub").textContent = inferred
      ? "Inferred from sensors other than the camera. Verifying: calling the resident, caregiver on standby."
      : "Confirmed by the camera. Caregiver notified.";
    const b = $("#fall-basis");
    b.className = `badge ${inferred ? "inf" : "obs"}`;
    b.textContent = inferred ? (simpleView() ? "ESTIMATED" : "INFERRED") : (simpleView() ? "SEEN" : "OBSERVED");
  }

  // ------------------------------------------------------------ alerts / recal
  function pushAlerts(fr) {
    if (!fr.alerts.length) return;
    alerts = fr.alerts.slice().reverse().concat(alerts).slice(0, 80);
    $("#alert-count").textContent = `${alerts.length}`;
    $("#alert-list").innerHTML = alerts.map((a) => `
      <li class="${a.level}"><span class="alert-t">${fmtT(a.t)}</span><span>${esc(a.text)}${a.basis ? `<span class="badge ${a.basis === "observed" ? "obs" : "inf"}">${a.basis}</span>` : ""}</span></li>`).join("");
  }

  function pushReports(fr) {
    const sc = fr.scorecard;
    $("#sc-outages").textContent = sc.outages_verified;
    $("#sc-state").textContent = sc.state_accuracy == null ? "—" : `${Math.round(sc.state_accuracy * 100)}%`;
    $("#sc-pos").textContent = sc.mean_position_error_m == null ? "—" : `${sc.mean_position_error_m.toFixed(2)} m`;
    if (!fr.reports.length) return;
    const list = $("#recal-list");
    const empty = list.querySelector(".empty");
    if (empty) empty.remove();
    for (const r of fr.reports) {
      const li = document.createElement("li");
      const ok = r.state_correct;
      let html = `<div class="rt">${r.label} back after ${Math.round(r.outage_s)} s <span class="${ok ? "ok" : "bad"}">${ok ? "✓ inference confirmed" : "✗ inference corrected"}</span></div>`;
      html += `<div>Inferred <b>${STATE_LABEL[r.state_inferred]}</b> · observed <b>${STATE_LABEL[r.state_observed]}</b></div>`;
      if (r.position_error_m != null) html += `<div>Position error <b>${r.position_error_m.toFixed(2)} m</b> · posture ${r.posture_inferred} → ${r.posture_observed} ${r.posture_inferred === r.posture_observed ? "✓" : "✗"}</div>`;
      html += `<div class="kv">readings inside 90% band: ${Math.round(r.within_90 * 100)}% · uncertainty scale ${r.scale_before.toFixed(2)} → ${r.scale_after.toFixed(2)}</div>`;
      li.innerHTML = html;
      list.prepend(li);
    }
  }

  // ------------------------------------------------------------ timeline
  function drawTimeline() {
    const c = $("#timeline");
    // never let the four sensor lanes get shorter than the 10 px labels (narrow windows, phones)
    const { ctx, w, h } = fit(c, 300 / 1400, false, 210);
    ctx.clearRect(0, 0, w, h);
    const L = 86, R = 8, T = 6;
    const pw = w - L - R;
    const showTruth = document.body.classList.contains("show-truth");
    const sitH = Math.round(h * 0.34), truthH = showTruth ? 8 : 0, gap = 6;
    const laneTop = T + sitH + gap + truthH + (showTruth ? gap : 0);
    const laneH = (h - laneTop - 18) / 4;
    const dx = pw / (HIST - 1);
    const n = history.length;
    const x0 = (i) => L + pw - (n - 1 - i) * dx;
    ctx.font = "600 10px Inter, sans-serif";
    ctx.fillStyle = C.muted; ctx.textAlign = "left";
    ctx.fillText("SITUATION", 6, T + sitH / 2 + 4);
    if (showTruth) ctx.fillText("TRUTH", 6, T + sitH + gap + 7);
    const LANE_LABEL = { camera: "CAMERA", audio: "MICROPHONE", vibration: "FLOOR VIB.", ambient: "AMBIENT" };
    MODS.forEach((m, j) => ctx.fillText(LANE_LABEL[m], 6, laneTop + j * laneH + laneH / 2 + 4));
    ctx.fillStyle = C.track;
    ctx.fillRect(L, T, pw, sitH);
    for (let j = 0; j < 4; j++) ctx.fillRect(L, laneTop + j * laneH + 2, pw, laneH - 4);
    history.forEach((f, i) => {
      const x = x0(i) - dx / 2;
      let y = T + sitH;
      for (const s of STATES) {
        const hh = f.probs[s] * sitH;
        ctx.fillStyle = STATE_COLOR[s];
        ctx.fillRect(x, y - hh, dx + 0.6, hh);
        y -= hh;
      }
      if (showTruth) { ctx.fillStyle = STATE_COLOR[f.truth]; ctx.fillRect(x, T + sitH + gap, dx + 0.6, truthH); }
      MODS.forEach((m, j) => {
        const st = f.status[m];
        if (st !== "LIVE") {
          ctx.fillStyle = rgba(STATUS_COLOR[st], st === "OFFLINE" ? 0.3 : 0.22);
          ctx.fillRect(x, laneTop + j * laneH + 2, dx + 0.6, laneH - 4);
        }
      });
    });
    MODS.forEach((m, j) => {
      ctx.beginPath();
      history.forEach((f, i) => {
        const y = laneTop + j * laneH + laneH - 4 - f.trust[m] * (laneH - 8);
        i ? ctx.lineTo(x0(i), y) : ctx.moveTo(x0(i), y);
      });
      ctx.strokeStyle = OBS; ctx.lineWidth = 1.5; ctx.stroke();
    });
    history.forEach((f, i) => {
      if (f.crit) {
        ctx.strokeStyle = CRIT; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x0(i), T); ctx.lineTo(x0(i), h - 16); ctx.stroke();
      }
    });
    ctx.fillStyle = C.dim; ctx.textAlign = "center";
    for (let s = 0; s <= 120; s += 30) ctx.fillText(s === 0 ? "now" : `-${s}s`, L + pw - (s / 0.5) * dx, h - 4);
  }

  // ------------------------------------------------------------ frame handler
  function onFrame(fr) {
    if (fr.error) { $("#caption-text").textContent = fr.error; return; }
    if (fr.t < lastT) { fx = []; history = []; alerts = []; trail = []; audit = []; phoneReset(); storyReset(); sessReset(); $("#alert-list").innerHTML = ""; $("#recal-list").innerHTML = ""; disp.init = false; }
    lastT = fr.t;
    frame = fr;
    audit.push(auditRecord(fr));
    if (audit.length > AUDIT_MAX) audit.shift();
    history.push({
      t: fr.t, probs: fr.situation.probs, truth: fr.truth.state,
      status: Object.fromEntries(MODS.map((m) => [m, fr.sensors[m].status])),
      trust: Object.fromEntries(MODS.map((m) => [m, fr.sensors[m].trust])),
      crit: fr.alerts.some((a) => a.level === "critical"),
    });
    if (history.length > HIST) history.shift();
    if (fr.position.present >= 0.5 && disp.init) {
      trail.push({ x: disp.x, y: disp.y, prov: fr.position.provenance });
      if (trail.length > 50) trail.shift();
    }
    if (!reducedMotion()) spawnFx(fr, performance.now());
    describeRoom(fr);
    sessTrack(fr);
    updateCaption(fr);
    $("#clock").textContent = `t = ${fr.t.toFixed(1)} s`;
    $("#pb-time").textContent = `t = ${fr.t.toFixed(1)} s`;
    trackStory(fr);
    updateCompare(fr);
    updateFixFirst(fr);
    updateChaos(fr);
    updateSensors(fr);
    updateSituation(fr);
    updateFallBanner(fr);
    pushAlerts(fr);
    pushReports(fr);
    updatePhone(fr);
    drawTimeline();
    if (fr.story_end) showStoryEnd();
  }

  // ------------------------------------------------------------ guided story: chapters, holds, spotlight
  // The server sends the current chapter, the panels to highlight ("focus") and, at the key moments, a
  // "hold": the clock stops until the presenter presses Continue, and everything else is dimmed.
  let held = false;
  function updateCaption(fr) {
    const guided = fr.mode === "guided";
    document.body.classList.toggle("guided", guided);     // the script breaks sensors itself: hide the fault controls
    const ch = guided ? fr.chapter : null;
    held = !!(guided && fr.hold);
    const tag = $("#caption-tag");
    tag.textContent = held ? "YOUR TURN" : ch ? `CHAPTER ${ch.n}/${ch.of}` : guided ? "GUIDED DEMO" : "FREE MODE";
    tag.className = "caption-tag" + (held ? " hold" : guided ? "" : " free");
    $("#caption-chapter").textContent = ch ? ch.title : "";
    $("#caption-text").textContent = held ? fr.hold.text : (fr.caption || "");
    $("#caption-bar").classList.toggle("held", held);
    $("#btn-continue").classList.toggle("hidden", !held);
    $("#pb-continue").classList.toggle("hidden", !held);
    $("#caption-fill").style.width = `${((fr.progress != null ? fr.progress : guided ? 0 : 1) * 100).toFixed(1)}%`;
    const live = $("#tab-live");
    const spot = held ? fr.hold.spot : [];
    const focus = guided && !held ? (fr.focus || []) : [];
    live.classList.toggle("spotlight", held);
    $$("[data-spot]", live).forEach((el) => {
      el.classList.toggle("spot", spot.includes(el.dataset.spot));
      el.classList.toggle("focus", focus.includes(el.dataset.spot));
    });
    const key = (held ? "h:" : "f:") + (held ? spot : focus).join(",");
    if (key !== lastSpotKey) { lastSpotKey = key; bringIntoView(held ? spot : focus); }
  }
  // Follow the story: when it moves to a panel that is off-screen, scroll it in below the pinned header.
  // Only on a change of focus, so it never fights someone scrolling by hand.
  let lastSpotKey = "";
  function bringIntoView(keys) {
    if (!$("#tab-live").classList.contains("active")) return;
    const els = keys.map((k) => $(`.grid [data-spot="${k}"]`)).filter(Boolean);
    if (!els.length) return;
    const head = $("#story-head");
    if (getComputedStyle(head).position !== "sticky") return;   // small screens: the caption isn't pinned, so don't scroll it away
    const topLimit = head.getBoundingClientRect().bottom + 8;
    const rs = els.map((e) => e.getBoundingClientRect());
    const top = Math.min(...rs.map((r) => r.top)), bottom = Math.max(...rs.map((r) => r.bottom));
    if (top >= topLimit && Math.min(bottom, top + 420) <= innerHeight) return;   // already visible enough
    window.scrollTo({ top: Math.max(0, scrollY + top - topLimit), behavior: "smooth" });
  }
  function continueStory() {
    if (!held) return;
    held = false;
    $("#btn-continue").classList.add("hidden");
    $("#pb-continue").classList.add("hidden");
    $("#caption-bar").classList.remove("held");
    $("#tab-live").classList.remove("spotlight");
    $$("#tab-live [data-spot]").forEach((el) => el.classList.remove("spot"));
    send({ type: "continue" });
  }

  // ------------------------------------------------------------ results in plain words (Simple view)
  async function renderSimpleResults(bm, pf) {
    const sv = await fetch("/api/sensor_value").then((r) => r.ok ? r.json() : null).catch(() => null);
    const pct0 = (v) => `${Math.round(v * 100)}%`;
    const SYS = [["anumaan", "Anumaan"], ["dropout_trained", "AI trained for missing sensors"],
                 ["standard_zero_fill", "Standard AI (not built for it)"], ["camera_only", "Camera-only monitor"]];
    const card = (icon, title, rows, note, lowerBetter) => {
      const max = Math.max(...rows.map((r) => r.v), 1e-9);
      return `<section class="res-card">
        <div class="res-head"><span class="res-icon">${icon}</span><h2>${title}</h2>${lowerBetter ? '<span class="res-hint">fewer is better</span>' : ""}</div>
        ${rows.map((r) => `<div class="res-row${r.ours ? " ours" : ""}">
          <span class="res-name">${r.name}</span>
          <div class="res-bar"><i style="width:${Math.max(2, (r.v / max) * 100)}%"></i></div>
          <span class="res-val">${r.text}</span></div>`).join("")}
        <p class="res-note">${note}</p></section>`;
    };
    if (bm) {
      const H = bm.headline, FC = bm.fall_counts_under_faults || {};
      const faultScen = Object.keys(bm.results).filter((k) => k !== "all_ok");
      const runs = faultScen.length * bm.config.episodes_per_scenario;
      const hours = (runs * bm.config.episode_s) / 3600;
      const falls = FC.anumaan ? FC.anumaan.falls : null;
      $("#res-intro").innerHTML = `We broke sensors on purpose in <b>${runs} test runs</b> it had never seen (${faultScen.length} kinds of failure, `
        + `about ${Math.round(hours)} hours of simulated home life)${falls ? `, and made her fall while sensors were broken: <b>${falls} falls</b> in total` : ""}. `
        + "Every system below is built from the same parts and trained on the same data; the only difference is how it copes with broken sensors.";
      const alarm = (v) => (v < 1 ? `1 every ${Math.round(1 / v)} hours` : `about ${Math.round(v)} an hour`);
      const fd = FC.dropout_trained, fz = FC.standard_zero_fill;
      const LAT = bm.fall_latency_anumaan;
      const ciA = FC.anumaan && FC.anumaan.exact_ci95;
      $("#res-cards").innerHTML = [
        card("🚨", "Falls caught", SYS.map(([m, name]) => ({
          name, ours: m === "anumaan", v: FC[m] ? FC[m].detected : H.fall_recall_under_faults[m],
          text: FC[m] ? `<b>${FC[m].detected}</b> of ${FC[m].falls}` : pct0(H.fall_recall_under_faults[m]),
        })), (ciA ? `With ${falls} falls, the honest claim is “at least ${Math.floor(ciA[0] * 100)}% of falls caught” (95% confidence), not a perfect 100%. ` : "")
          + (fd ? `The AI trained for missing sensors misses ${fd.falls - fd.detected}; the standard AI misses ${fz.falls - fz.detected}. ` : "")
          + (LAT && LAT.max_s === 0 ? "Every Anumaan alert came within half a second of the fall." : "")),
        card("🏠", "Knows what she's doing", SYS.map(([m, name]) => ({
          name, ours: m === "anumaan", v: H.accuracy_under_faults[m], text: `<b>${pct0(H.accuracy_under_faults[m])}</b>`,
        })), "Walking, cooking, resting or fallen: checked every half second while sensors were broken."),
        card("🔕", "False alarms", SYS.map(([m, name]) => ({
          name, ours: m === "anumaan", v: H.false_alarms_per_hour_under_faults[m], text: `<b>${alarm(H.false_alarms_per_hour_under_faults[m])}</b>`,
        })), "Few false alarms means the family keeps trusting the real ones. The AI trained for missing sensors copes when a sensor disappears, "
          + `but trusts one that is frozen or noisy, so it cries wolf. Counted over the same ~${Math.round(hours)} hours of test time.`, true),
        card("🙈", "Shows broken data as if it were live", [
          { name: "Anumaan", ours: true, v: H.false_observation_rate.anumaan, text: `<b>almost never</b> (${(H.false_observation_rate.anumaan * 100).toFixed(1)}%)` },
          { name: "Replays last reading", v: H.false_observation_rate.last_value_hold, text: `<b>every time</b> (${pct0(H.false_observation_rate.last_value_hold)})` },
          { name: "Standard AI", v: H.false_observation_rate.standard_zero_fill, text: `<b>${pct0(H.false_observation_rate.standard_zero_fill)}</b> of the time` },
          ...(H.false_observation_rate.dropout_trained != null ? [{ name: "AI trained for missing sensors", v: H.false_observation_rate.dropout_trained,
            text: `<b>${pct0(H.false_observation_rate.dropout_trained)}</b> of the time` }] : []),
        ], "When a sensor is offline or frozen, Anumaan says it is estimating instead of pretending it can see.", true),
      ].join("");
    } else {
      $("#res-cards").innerHTML = '<div class="panel">Results not generated yet: run <code>python -m anumaan.benchmark</code>.</div>';
    }
    if (pf) {
      const tile = (big, small) => `<div class="res-tile"><b>${big}</b><span>${small}</span></div>`;
      $("#res-cheap").innerHTML = [
        tile(`${pf.engine_step_ms.mean < 1 ? "Under 1 ms" : `${pf.engine_step_ms.mean.toFixed(1)} ms`}`, "to think, each half second"),
        tile("No GPU", "no cloud AI, no tokens, no internet needed"),
        tile(`${pf.model_file_mb.toFixed(1)} MB`, "of models: fits a small home hub"),
        tile(`~${pf.homes_per_cpu_core_realtime}`, "homes followed live by one CPU core"),
      ].join("");
    }
    if (sv) {
      const C2 = sv.combos, N = sv.episodes;
      const nice = PLAIN;
      const icon = { camera: "📷", audio: "🎙️", vibration: "👣", ambient: "🌬️" };
      $("#res-sensors").innerHTML = MODS.map((m) => {
        const c = C2[m];
        const ok = c.falls_caught === c.falls;
        return `<div class="res-sensor${ok ? "" : " warn"}"><span class="rs-icon">${icon[m]}</span>
          <div><b>If only the ${nice[m]} breaks</b>
          <span>${ok ? "still catches every fall" : `catches ${c.falls_caught} of ${c.falls} falls`} · knows what she's doing ${pct0(c.accuracy)} of the time</span></div></div>`;
      }).join("");
      const mf = C2["audio+vibration"], all3 = C2["camera+audio+vibration"];
      if (mf && all3) {
        $("#res-danger").innerHTML = `<b>The one risky combination:</b> microphone and floor sensor broken together. Falls caught drop to ${mf.falls_caught} of ${mf.falls}, `
          + `and to ${all3.falls_caught} of ${all3.falls} if the camera is out too. That's why Anumaan tells the family which sensor to fix first.`;
      }
      $("#res-sensors-hint").textContent = `same ${N} test runs for every case`;
      $("#res-sensors-panel").classList.remove("hidden");
    }
  }

  async function renderSensorValue() {
    const sv = await fetch("/api/sensor_value").then((r) => r.ok ? r.json() : null).catch(() => null);
    if (!sv) return;
    const rows = Object.values(sv.combos).filter((c) => c.broken.length).sort((a, b) =>
      a.broken.length - b.broken.length || b.falls_caught - a.falls_caught || b.accuracy - a.accuracy);
    const all = sv.combos.none;
    const pctA = (v) => `${Math.round(v * 100)}%`;
    const tr = (c) => {
      const fallCls = c.falls_caught === c.falls ? "good" : c.falls_caught >= c.falls * 0.75 ? "warn" : "bad";
      const label = c.broken.length === 4 ? "All four (no sensor coverage alert instead)" : c.broken.map((m) => cap(PLAIN[m])).join(" + ");
      return `<tr><td class="mname">${label}</td><td class="v ${fallCls}">${c.falls_caught}/${c.falls}</td>
        <td class="v">${pctA(c.accuracy)}<div class="cellbar"><i style="width:${Math.max(2, c.accuracy * 100)}%"></i></div></td></tr>`;
    };
    $("#sv-table").innerHTML = `<tr><th>Broken sensors</th><th>Falls caught</th><th>Knows what she's doing</th></tr>
      <tr class="ours"><td class="mname">None (all working)</td><td class="v good">${all.falls_caught}/${all.falls}</td><td class="v">${pctA(all.accuracy)}<div class="cellbar"><i style="width:${all.accuracy * 100}%"></i></div></td></tr>`
      + rows.map(tr).join("");
    $("#sv-hint").textContent = "drives the “Fix this sensor first” advice";
    if (!$("#sv-means")) $("#sv-note").insertAdjacentHTML("beforebegin", '<p class="means" id="sv-means">In plain words: if these sensors break, how many of 20 falls it still catches, and how often it still knows what she is doing.</p>');
    $("#sv-note").textContent = `Every combination of broken sensors, on the same ${sv.episodes} held-out runs with one fall each. `
      + "Anumaan still catches every fall in most combinations; the dangerous ones are losing the microphone and floor sensor together, "
      + "since those are the two that feel and hear an impact. If the camera is gone as well, it catches almost none, so those are the sensors to fix first.";
    $("#sv-panel").classList.remove("hidden");
  }

  // ------------------------------------------------------------ "Fix this sensor first"
  // Which broken sensor to repair first, from a measured table (artifacts/sensor_value.json): falls caught
  // in held-out runs with exactly these sensors missing, and with each one of them repaired.
  const PLAIN = { camera: "camera", audio: "microphone", vibration: "floor sensor", ambient: "motion & air sensor" };
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  let fixKey = "";
  function updateFixFirst(fr) {
    const box = $("#fix-first"), ff = fr.fix_first;
    if (!ff || !ff.ranked.length) { box.classList.add("hidden"); fixKey = ""; return; }
    const key = JSON.stringify(ff);
    if (key === fixKey) return;
    fixKey = key;
    if (ff.ranked[0]) announce(`Fix first: the ${PLAIN[ff.ranked[0].modality]}.`);
    const top = ff.ranked[0], N = ff.falls;
    const pctA = (v) => `${Math.round(v * 100)}%`;
    let gain, head = `Fix the ${PLAIN[top.modality]} first`;
    if (top.falls_after > ff.falls_now) {
      gain = `Falls caught: <b class="bad">${ff.falls_now}/${N}</b> now → <b class="good">${top.falls_after}/${N}</b> after the fix`;
    } else if (top.accuracy_after - ff.accuracy_now >= 0.01) {
      gain = `Falls are still caught (${ff.falls_now}/${N}). Knowing what she's doing: <b class="bad">${pctA(ff.accuracy_now)}</b> → <b class="good">${pctA(top.accuracy_after)}</b>`;
    } else {
      head = ff.ranked.length > 1 ? "No urgent repair" : `${cap(PLAIN[top.modality])} broken: low urgency`;
      gain = `Anumaan copes almost as well without ${ff.ranked.length > 1 ? "them" : "it"} (falls ${ff.falls_now}/${N}, situation ${pctA(ff.accuracy_now)}).`;
    }
    const rest = ff.ranked.slice(1).map((r) => {
      const d = r.falls_after - ff.falls_now;
      return `${PLAIN[r.modality]}${d > 0 ? ` (+${d} falls)` : ""}`;
    });
    box.innerHTML = `<div class="ff-head"><span class="ff-icon">🔧</span><b>${head}</b></div>
      <div class="ff-gain">${gain}</div>
      <div class="ff-why">${top.reason}</div>
      ${rest.length ? `<div class="ff-then">Then: ${rest.join(" · ")}</div>` : ""}
      <div class="ff-src">Measured on ${N} test runs with these sensors missing</div>`;
    box.classList.remove("hidden");
  }

  // ------------------------------------------------------------ chaos button
  // Screen readers hear a change once, not a region that refreshes every half second.
  let lastSaid = "";
  function announce(text) {
    if (text === lastSaid) return;
    lastSaid = text;
    $("#sr-status").textContent = text;
  }
  const reducedMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let lastDesc = "";
  function describeRoom(fr) {
    const p = fr.position, s = fr.situation;
    let d;
    if (!p || p.present < 0.5) d = "Room map: nobody detected in the room.";
    else {
      const where = place(p);
      const how = p.provenance === "inferred" ? "Position estimated from other sensors, not seen." : "Position seen on camera.";
      d = `Room map: ${RESIDENT} is ${where}, ${(STATE_LABEL[s.state] || s.state).toLowerCase()}. ${how}`;
    }
    const down = MODS.filter((m) => fr.sensors[m].status !== "LIVE").map((m) => PLAIN[m]);
    if (down.length) d += ` Not working: ${down.join(", ")}.`;
    if (d !== lastDesc) { lastDesc = d; $("#room-desc").textContent = d; }
  }
  let sess = null;
  function sessReset() {
    sess = { t0: null, frames: 0, estimated: 0, falls: 0, caught: 0, camAlerts: 0, chaos: 0, chaosCaught: 0,
             up: Object.fromEntries(MODS.map((m) => [m, 0])), drops: Object.fromEntries(MODS.map((m) => [m, 0])),
             wasLive: Object.fromEntries(MODS.map((m) => [m, true])), prevFallen: false, prevCam: false, alertSeen: false };
  }
  sessReset();
  function sessTrack(fr) {
    if (sess.t0 == null) sess.t0 = fr.t;
    sess.frames += 1;
    if (fr.situation.basis !== "observed") sess.estimated += 1;
    for (const m of MODS) {
      const live = fr.sensors[m].status === "LIVE";
      if (live) sess.up[m] += 1;
      if (sess.wasLive[m] && !live) sess.drops[m] += 1;
      sess.wasLive[m] = live;
    }
    const fallen = fr.truth && fr.truth.state === "fallen";
    if (fallen && !sess.prevFallen) { sess.falls += 1; sess.alertSeen = false; }
    if (fallen && fr.fall_alert.active && !sess.alertSeen) { sess.caught += 1; sess.alertSeen = true; }
    sess.prevFallen = fallen;
    const cam = !!(fr.baseline && fr.baseline.fall_alert);
    if (cam && !sess.prevCam) sess.camAlerts += 1;
    sess.prevCam = cam;
    if (sess.frames % 4 === 0) renderHealthLog();
  }
  function renderHealthLog() {
    const el = $("#health-log");
    if (!el || !sess.frames) return;
    el.innerHTML = `<div class="hl-title">Sensor health this session</div>` + MODS.map((m) => {
      const up = sess.up[m] / sess.frames, d = sess.drops[m];
      return `<div class="hl-row"><span class="hl-name">${MOD_LABEL[m]}</span>
        <div class="hl-bar"><i style="width:${Math.max(1, up * 100)}%" class="${up > 0.95 ? "good" : up > 0.7 ? "warn" : "bad"}"></i></div>
        <span class="hl-val">${Math.round(up * 100)}% working${d ? ` · failed ${d}×` : ""}</span></div>`;
    }).join("");
  }
  function showSummary() {
    seen("summary_opened");
    const mins = sess.t0 == null ? 0 : (frame.t - sess.t0) / 60;
    const est = sess.frames ? Math.round((sess.estimated / sess.frames) * 100) : 0;
    const drops = MODS.reduce((a, m) => a + sess.drops[m], 0);
    const sc = frame.scorecard || {};
    const stat = (cls, big, small) => `<div class="se-stat ${cls}"><b>${big}</b><span>${small}</span></div>`;
    $("#sum-grid").innerHTML = [
      stat(sess.falls && sess.caught === sess.falls ? "good" : "", sess.falls ? `${sess.caught} of ${sess.falls}` : "0",
        sess.falls ? "falls that Anumaan raised an alert for" : "falls so far: press ⚠ Fall or ⚡ Chaos"),
      stat("", `${sess.camAlerts}`, "alerts from the typical camera monitor in the same time"),
      stat("", `${drops}`, `sensor failures handled in ${mins < 1 ? "under a minute" : `${Math.round(mins)} min`}`),
      stat("", `${est}%`, "of the time Anumaan was estimating (and said so) rather than seeing"),
    ].join("");
    $("#sum-note").textContent = sc.outages_verified
      ? `When sensors came back, it checked ${sc.outages_verified} of its own guesses${sc.state_accuracy != null ? `: the situation was right ${Math.round(sc.state_accuracy * 100)}% of the time` : ""}.`
      : "Break a sensor and bring it back: Anumaan will grade the guesses it made while it was gone.";
    $("#sum-modal").classList.remove("hidden");
    $("#sum-close").focus();
  }
  let chaosPinged = false;
  function updateChaos(fr) {
    const bar = $("#chaos-bar"), c = fr.chaos;
    if (!c) { bar.classList.add("hidden"); chaosPinged = false; return; }
    if (c.result && !chaosPinged) {
      chaosPinged = true; seen("chaos_finished");
      announce(c.result.caught ? `Chaos test: fall caught with ${Object.keys(c.broken).length} of 4 sensors broken.` : "Chaos test: fall missed.");
    }
    bar.classList.remove("hidden");
    const names = Object.entries(c.broken).map(([m, mode]) => `${cap(PLAIN[m])} (${mode})`).join(" · ");
    const n = Object.keys(c.broken).length;
    const tag = $("#chaos-tag"), main = $("#chaos-main"), sub = $("#chaos-sub");
    const r = c.result;
    if (!r) {
      tag.textContent = "⚡ CHAOS"; tag.className = "chaos-tag";
      main.textContent = `Broken at random: ${names}`;
      sub.textContent = c.phase === "broken" ? `She falls in ${Math.ceil(c.fall_in_s)} s. Will Anumaan still catch it?` : "She has fallen…";
      return;
    }
    tag.textContent = r.caught ? "✔ CAUGHT" : "✖ MISSED";
    tag.className = "chaos-tag " + (r.caught ? "ok" : "bad");
    main.textContent = r.caught
      ? `Fall caught in ${r.latency_s} s with ${n} of 4 sensors broken`
      : `Fall missed with ${n} of 4 sensors broken`;
    const them = r.baseline_caught ? "caught it too" : (r.camera_broken && !r.baseline_available ? "camera unavailable, no alert" : "no alert");
    const after = c.phase === "restored" ? "Sensors are back: Anumaan is checking its guesses." : `Sensors come back in ${Math.ceil(c.restore_in_s)} s.`;
    sub.textContent = `Typical camera monitor: ${them}. Broken: ${names}. ${r.caught ? "" : "See “Fix first” in Sensors for the repair that matters. "}${after}`;
  }

  // ------------------------------------------------------------ side-by-side with a typical camera monitor
  function updateCompare(fr) {
    const s = fr.situation, fa = fr.fall_alert, bl = fr.baseline, blind = fr.coverage && fr.coverage.blind;
    const tag = (cls, txt) => `<span class="badge ${cls}">${txt}</span>`;
    // Anumaan: one plain answer to "is she OK?", with seen / estimated always visible
    const seen = s.basis === "observed";
    const missing = MODS.filter((m) => ["inferred", "unavailable"].includes(fr.sensors[m].provenance)).map((m) => PLAIN[m]);
    const missTxt = missing.length ? `${cap(missing.join(", "))} ${missing.length > 1 ? "are" : "is"} down: estimating from the other sensors.` : "";
    let tone, icon, title, badge, sub;
    if (blind) {
      tone = "alert"; icon = "!"; title = "Can't sense the home"; badge = ["na", "no sensors"];
      sub = "Every sensor is down. Asking someone to check in on her.";
    } else if (fa.active) {
      tone = "alert"; icon = "!";
      if (fa.basis === "observed") { title = "Fall confirmed"; badge = ["obs", "seen on camera"]; sub = "Family alerted: please go now."; }
      else { title = "Possible fall"; badge = ["inf", "estimated · not seen"]; sub = "Heard and felt, but not seen. Asking someone to check on her."; }
    } else if (s.state === "fallen") {
      tone = "alert"; icon = "!"; title = "Fallen"; badge = seen ? ["obs", "seen on camera"] : ["inf", "estimated · not seen"]; sub = "Checking on her.";
    } else if (s.state === "empty") {
      tone = "idle"; icon = "–"; title = "Nobody home"; badge = seen ? ["obs", "seen on camera"] : ["inf", "estimated"]; sub = missTxt || "The room is empty.";
    } else if (seen) {
      tone = "ok"; icon = "✓"; title = `Maa is OK · ${STATE_LABEL[s.state]}`; badge = ["obs", "seen on camera"]; sub = "No alerts.";
    } else {
      tone = "maybe"; icon = "≈"; title = `Maa is probably OK · ${STATE_LABEL[s.state]}`; badge = ["inf", "estimated · not seen"];
      sub = missTxt || "Estimating from the trusted sensors.";
    }
    const hero = $("#compare");
    for (const t of ["wait", "ok", "maybe", "alert", "idle"]) hero.classList.toggle(`tone-${t}`, t === tone);
    $("#hero-icon").textContent = icon;
    $("#hero-title").textContent = title;
    announce(`${title}. ${badge[1]}.`);
    const hb = $("#hero-badge");
    hb.className = `badge ${badge[0]}`;
    hb.textContent = badge[1];
    $("#hero-sub").textContent = sub;
    const usable = fr.coverage ? fr.coverage.usable_sensors : 4;
    $("#hero-using").textContent = usable === 4 ? "using all 4 sensors" : `using ${usable} of 4 sensors`;
    // camera-only baseline
    const ts = $("#cmp-them-state"), ta = $("#cmp-them-alert");
    if (!bl) return;
    const camFault = fr.faults && fr.faults.camera;
    if (!bl.available) {
      ts.innerHTML = `Camera unavailable ${tag("na", "status unknown")}`;
      ts.className = "cmp-state off";
    } else {
      const fooled = camFault === "dark" || camFault === "frozen";
      ts.innerHTML = `${STATE_LABEL[bl.state]} ${fooled ? `<small class="fooled">trusting a ${camFault} camera</small>` : ""}`;
      ts.className = "cmp-state" + (fooled && bl.state !== fr.truth.state ? " wrong" : "");
    }
    if (bl.fall_alert) {
      const late = story.themAlertT != null && story.usAlertT != null ? story.themAlertT - story.usAlertT : 0;
      ta.className = "cmp-alert crit";
      ta.textContent = late >= 2 ? `⚠ Fall alert · ${Math.round(late)} s after Anumaan` : "⚠ Fall alert";
    } else if (fa.active) { ta.className = "cmp-alert miss"; ta.textContent = "No alert: it can't tell she fell"; }
    else { ta.className = "cmp-alert"; ta.textContent = bl.available ? "No alerts" : "No alerts possible"; }
  }

  // ------------------------------------------------------------ end-of-story scorecard
  let story = {};
  function storyReset() { story = {}; $("#story-end").classList.add("hidden"); }
  function trackStory(fr) {
    if (story.fallT == null && fr.truth.state === "fallen") story.fallT = fr.t;
    if (story.usAlertT == null && fr.fall_alert.active) { story.usAlertT = fr.t; story.usCamOff = fr.sensors.camera.status !== "LIVE"; }
    if (story.themAlertT == null && fr.baseline && fr.baseline.fall_alert) story.themAlertT = fr.t;
    for (const r of fr.reports) if (r.modality === "camera" && story.posErr == null) { story.posErr = r.position_error_m; story.stateOk = r.state_correct; }
  }
  let benchCache = null;
  async function showStoryEnd() {
    seen("story_finished");
    const st = story;
    if (st.usAlertT == null) return;
    const lag = st.fallT != null ? Math.max(0, st.usAlertT - st.fallT) : null;
    $("#se-us").textContent = lag == null ? "Caught" : lag <= 0.5 ? "< 1 s" : `${lag.toFixed(1)} s`;
    $("#se-us-t").textContent = st.usCamOff ? "from the fall to Anumaan's alert, with the camera off" : "from the fall to Anumaan's alert";
    if (st.themAlertT != null) {
      $("#se-them").textContent = `${Math.round(st.themAlertT - st.usAlertT)} s later`;
      $("#se-them-t").textContent = "the typical camera monitor only alerted once the camera came back";
    } else {
      $("#se-them").textContent = "No alert";
      $("#se-them-t").textContent = "from the typical camera monitor";
    }
    $("#se-pos").textContent = st.posErr != null ? `${st.posErr.toFixed(2)} m` : "—";
    $("#se-pos-t").textContent = st.posErr != null
      ? `how far off its position guess was, checked against the camera on return${st.stateOk ? " · situation guess correct" : ""}`
      : "position error when it checked its own guess";
    $("#story-end").classList.remove("hidden");
    try {
      benchCache = benchCache || await fetch("/api/benchmark").then((r) => r.json());
      const fc = benchCache.fall_counts_under_faults;
      $("#se-bench").textContent = `${fc.anumaan.detected}/${fc.anumaan.falls}`;
      $("#se-bench-t").textContent = `falls caught in testing with sensors failing (AI trained for missing sensors ${fc.dropout_trained.detected}/${fc.dropout_trained.falls} · standard AI ${fc.standard_zero_fill.detected}/${fc.standard_zero_fill.falls} · camera-only ${fc.camera_only.detected}/${fc.camera_only.falls})`;
    } catch (e) { $("#se-bench").textContent = "—"; }
  }

  // ------------------------------------------------------------ caregiver phone
  // Turns engine output into what a family member would actually receive: few messages, plain words,
  // and an honest "seen" vs "estimated" on every one. Sensor faults alone never ping the phone.
  const RESIDENT = "Maa";
  let ZONES_M = { bed: [0.96, 1.1], sofa: [1.2, 4.0], kitchen: [5.04, 1.0], door: [5.64, 4.6], table: [3.72, 3.1] };
  const ZONE_PLACE = { bed: "in the bedroom", sofa: "in the living room", kitchen: "in the kitchen", door: "near the front door", table: "by the dining table" };
  const STATE_PHRASE = {
    empty: "Nobody is home", walking: `${RESIDENT} is moving around`, sitting: `${RESIDENT} is sitting`,
    cooking: `${RESIDENT} is cooking`, resting: `${RESIDENT} is resting in bed`, fallen: `${RESIDENT} may be on the floor`,
  };
  const SHORT = { camera: "Camera", audio: "Mic", vibration: "Floor sensor", ambient: "Motion/air sensor" };
  let phone = { notes: [], lastSeen: null };

  // lower-case a phrase for mid-sentence use without lower-casing the resident's name
  const lc = (p) => (p.startsWith(RESIDENT) ? p : p[0].toLowerCase() + p.slice(1));
  function phoneReset() { phone = { notes: [], lastSeen: null, esc: null }; renderPhoneNotes(); renderEscalation(0); }

  // Who gets called, and when, until someone says "I'm on it". Demo timings are shortened.
  const FAMILY = "Priya (daughter)", NEIGHBOUR = "Mr. Rao (neighbour)";
  function escalationSteps(basis) {
    return basis === "inferred"
      ? [[0, `Calling ${RESIDENT}'s phone to check on her`], [10, `No answer: alerting ${FAMILY}`],
         [30, `No reply: calling ${NEIGHBOUR}`], [60, "Still no reply: calling an ambulance (108)"]]
      : [[0, `Alerting ${FAMILY}`], [15, `No reply: calling ${NEIGHBOUR}`], [45, "Still no reply: calling an ambulance (108)"]];
  }
  function renderEscalation(t) {
    const el = $("#ph-esc");
    if (!el) return;
    const e = phone.esc;
    if (!e) { el.classList.add("hidden"); el.innerHTML = ""; return; }
    el.classList.remove("hidden");
    const since = t - e.t0;
    if (e.ack != null) {
      el.innerHTML = `<div class="esc-done">✓ ${FAMILY.split(" ")[0]} is on the way <small>at ${fmtT(e.ack)} · nobody else will be called</small></div>`;
      return;
    }
    const steps = escalationSteps(e.basis);
    if (!$("#esc-steps")) {   // build once per alert; only the step list changes after that, so the button stays clickable
      el.innerHTML = `<div class="esc-title">If nobody responds</div><ol class="esc-steps" id="esc-steps"></ol>`
        + `<button class="btn small primary esc-ack" id="esc-ack">I'm on it</button><small class="esc-note">demo timings, shortened</small>`;
    }
    const html = steps.map(([at, txt], i) => {
      const done = since >= at, next = !done && (i === 0 || since >= steps[i - 1][0]);
      return `<li class="${done ? "done" : next ? "next" : ""}"><span>${done ? "✓" : next ? `in ${Math.ceil(at - since)} s` : `+${at} s`}</span>${txt}</li>`;
    }).join("");
    const ol = $("#esc-steps");
    if (ol.innerHTML !== html) ol.innerHTML = html;
  }

  function place(pos) {
    if (!pos || pos.present < 0.5) return "at home";
    let best = null, bd = 1e9;
    for (const [k, [x, y]] of Object.entries(ZONES_M)) {
      const d = Math.hypot(pos.x_m - x, pos.y_m - y);
      if (d < bd) { bd = d; best = k; }
    }
    return bd < 1.8 ? ZONE_PLACE[best] : "at home";
  }

  function updatePhone(fr) {
    const s = fr.situation, blind = fr.coverage && fr.coverage.blind;
    // status pill: is the family actually covered right now?
    const mon = $("#ph-mon");
    const off = MODS.filter((m) => fr.sensors[m].status !== "LIVE");
    if (blind) { mon.className = "ph-mon crit"; mon.textContent = "Not monitoring: no sensors"; }
    else if (!off.length) { mon.className = "ph-mon ok"; mon.textContent = "All 4 sensors working"; }
    else {
      const word = { OFFLINE: "off", STUCK: "frozen", DEGRADED: "noisy", INCONSISTENT: "unreliable", RECOVERING: "reconnecting" };
      mon.className = "ph-mon warn";
      mon.textContent = `${off.map((m) => `${SHORT[m]} ${word[fr.sensors[m].status] || "unreliable"}`).join(", ")} · still monitoring`;
    }
    // "right now" line, with the basis spelled out
    if (!blind) phone.lastSeen = { state: s.state, t: fr.t };
    let now;
    if (blind && phone.lastSeen) {
      now = `Last known: ${lc(STATE_PHRASE[phone.lastSeen.state])}<small>${Math.round(fr.t - phone.lastSeen.t)} s ago · nothing can be seen right now</small>`;
    } else {
      const lead = s.confidence < 0.75 && s.state !== "empty" ? `Probably: ${lc(STATE_PHRASE[s.state])}` : STATE_PHRASE[s.state];
      const camOn = fr.sensors.camera.provenance === "observed";
      const basis = s.basis === "observed" ? "seen on camera" : camOn ? "estimated from the home's sensors" : "estimated from other sensors · camera off";
      now = `${lead} ${place(fr.position)}<small>${basis}</small>`;
    }
    $("#ph-now").innerHTML = now;
    // notifications, only for things a family member must act on or can stop worrying about
    for (const a of fr.alerts) {
      const where = place(fr.position);
      let n = null;
      if (a.kind === "fall" && a.basis === "inferred") {
        n = { lvl: "warn", title: "Possible fall", tag: "inf", body: `${RESIDENT} may have fallen ${where}. The camera couldn't see it, so we're calling her to check. You're on standby.`, chips: [`Call ${RESIDENT}`, "I'll go"] };
      } else if (a.kind === "fall" && /CONFIRMED/.test(a.text)) {
        n = { lvl: "crit", title: "Fall confirmed", tag: "obs", body: `The camera now shows ${RESIDENT} on the floor ${where}. Please act now.`, chips: ["Call ambulance", "I'm on my way"] };
      } else if (a.kind === "fall") {
        n = { lvl: "crit", title: "Fall seen on camera", tag: "obs", body: `${RESIDENT} has fallen ${where}. Please act now.`, chips: ["Call ambulance", "I'm on my way"] };
      } else if (a.kind === "fall_clear") {
        n = { lvl: "ok", title: `${RESIDENT} is up again`, body: "The fall alert has been closed." };
      } else if (a.kind === "coverage" && a.level === "critical") {
        const last = phone.lastSeen ? lc(STATE_PHRASE[phone.lastSeen.state]) : "unknown";
        n = { lvl: "crit", title: "Can't see the home", body: `Every sensor is offline. Last known: ${last}. Please check on ${RESIDENT}.`, chips: [`Call ${RESIDENT}`] };
      } else if (a.kind === "coverage") {
        n = { lvl: "ok", title: "Monitoring is back", body: "Sensors are reporting again." };
      }
      if (n) { n.t = a.t; phone.notes.unshift(n); }
    }
    if (phone.notes.length > 5) phone.notes.length = 5;
    if (fr.alerts.length) renderPhoneNotes();
    const fa = fr.fall_alert;
    if (fa && fa.active) {
      if (!phone.esc) phone.esc = { t0: fr.t, basis: fa.basis, ack: null };
      renderEscalation(fr.t);
    } else if (phone.esc) { phone.esc = null; renderEscalation(fr.t); }
  }

  function renderPhoneNotes() {
    const el = $("#ph-list");
    if (!el) return;
    el.innerHTML = phone.notes.length ? phone.notes.map((n) => `
      <li class="ph-note ${n.lvl}">
        <div class="ph-head"><b>${n.title}</b><span class="ph-time">${fmtT(n.t)}</span></div>
        <div>${esc(n.body)}</div>
        ${n.tag ? `<span class="ph-tag ${n.tag}">${n.tag === "inf" ? "ESTIMATED, NOT SEEN" : "SEEN ON CAMERA"}</span>` : ""}
        ${n.chips ? `<div class="ph-chips" aria-hidden="true">${n.chips.map((c) => `<span>${c}</span>`).join("")}</div>` : ""}
      </li>`).join("")
      : `<li class="empty">Nothing to report. You only hear from us when something needs you, not every time a sensor hiccups.</li>`;
  }

  // ------------------------------------------------------------ audit log
  function auditRecord(fr) {
    const s = fr.situation;
    return {
      t: fr.t,
      decision: { state: s.state, confidence: s.confidence, basis: s.basis, uncertainty: s.uncertainty, probs: s.probs, explanation: s.explanation },
      evidence: s.evidence.map((e) => ({ sensor: e.modality, weight: e.trust, suggests: e.top, p: e.p, cues: e.cues })),
      sensors: Object.fromEntries(MODS.map((m) => {
        const x = fr.sensors[m];
        return [m, { status: x.status, trust: x.trust, provenance: x.provenance, reasons: x.reasons, observed: x.observed, inferred: x.inferred }];
      })),
      position: fr.position,
      fall_alert: fr.fall_alert,
      coverage: fr.coverage,
      alerts: fr.alerts,
      self_checks: fr.reports,
      simulation: { injected_faults: fr.faults, ground_truth: fr.truth },
    };
  }

  function exportAudit() {
    if (!audit.length) return;
    const n = audit.length;
    const count = (arr) => arr.reduce((c, k) => ((c[k] = (c[k] || 0) + 1), c), {});
    const allAlerts = audit.flatMap((r) => r.alerts);
    const statusShare = Object.fromEntries(MODS.map((m) => {
      const c = count(audit.map((r) => r.sensors[m].status));
      return [m, Object.fromEntries(Object.entries(c).map(([k, v]) => [k, +(v / n).toFixed(3)]))];
    }));
    const doc = {
      schema: "anumaan.audit/v1",
      generated_at: new Date().toISOString(),
      engine_version: $("#ver").textContent || null,
      description: "Per-tick decision trace from the Anumaan engine: what it decided, on which evidence, how much it trusted each sensor, and which values were observed versus inferred.",
      field_guide: {
        "decision.basis": "observed = a live, trusted camera agrees with the fused decision; inferred = decided without that confirmation",
        "sensors.*.provenance": "observed | observed_low_trust | inferred | unavailable (an inferred value is a reconstruction, never a measurement)",
        "sensors.*.trust": "0-1 weight of that sensor in fusion, from availability, liveness, noise and cross-sensor consistency",
        "sensors.*.inferred": "reconstructed reading with per-feature 1-sigma uncertainty (present when the sensor is missing or untrusted)",
        "self_checks": "on reconnect: inferred vs. observed state/position and the uncertainty-scale update",
        "simulation": "demo-only metadata (injected faults, hidden ground truth); never visible to the engine",
      },
      summary: {
        ticks: n,
        span_s: [audit[0].t, audit[n - 1].t],
        tick_interval_s: 0.5,
        share_of_time_inferred: +(audit.filter((r) => r.decision.basis === "inferred").length / n).toFixed(3),
        decisions: count(audit.map((r) => r.decision.state)),
        alerts_by_level: count(allAlerts.map((a) => a.level)),
        fall_alerts: allAlerts.filter((a) => a.kind === "fall").map((a) => ({ t: a.t, basis: a.basis, text: a.text })),
        time_without_any_sensor_s: +(audit.filter((r) => r.coverage && r.coverage.blind).length * 0.5).toFixed(1),
        self_checks: audit.flatMap((r) => r.self_checks),
        sensor_status_share: statusShare,
      },
      records: audit,
    };
    // readable header, then one decision per line (compact and grep-friendly)
    const text = JSON.stringify({ ...doc, records: "__RECORDS__" }, null, 2)
      .replace('"__RECORDS__"', "[\n" + audit.map((r) => "  " + JSON.stringify(r)).join(",\n") + "\n  ]");
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `anumaan-audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ------------------------------------------------------------ websocket
  // One connection per tab. If it drops, retry with back-off in the same mode; if the server is full, wait and retry.
  const conn = { mode: "guided", tries: 0, timer: null, gotFrame: false, wakeTimer: null };
  function connBanner(text, retryIn) {
    clearInterval(conn.timer);
    const el = $("#conn");
    el.classList.remove("hidden");
    let left = retryIn;
    const paint = () => { $("#conn-text").textContent = left != null ? `${text} Trying again in ${left} s…` : text; };
    paint();
    if (retryIn != null) {
      conn.timer = setInterval(() => { left -= 1; if (left <= 0) { clearInterval(conn.timer); connect(conn.mode); } else paint(); }, 1000);
    }
  }
  function connect(mode) {
    clearInterval(conn.timer);
    conn.mode = mode || conn.mode || "guided";
    if (ws) { ws.onclose = null; ws.close(); }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws?mode=${conn.mode}`);
    conn.gotFrame = false;
    clearTimeout(conn.wakeTimer);
    conn.wakeTimer = setTimeout(() => {          // free hosts sleep when idle; say so instead of looking broken
      if (!conn.gotFrame) $("#caption-text").textContent = "Waking up the demo server… on a free host the first visit can take up to a minute. Thanks for waiting.";
    }, 4000);
    ws.onopen = () => { send({ type: "speed", value: currentSpeed() }); };
    ws.onmessage = (ev) => {
      const fr = JSON.parse(ev.data);
      if (fr.error === "busy") {
        ws.onclose = null;
        clearTimeout(conn.wakeTimer);
        $("#caption-text").textContent = "Waiting for a free slot on the demo server…";
        connBanner(fr.reason === "too many tabs"
          ? "This demo is already open in several of your tabs. Close one, or wait."
          : "The demo server is full right now (lots of visitors).", fr.retry_s || 20);
        return;
      }
      if (!conn.gotFrame) { conn.gotFrame = true; conn.tries = 0; $("#conn").classList.add("hidden"); }
      if (fr.mode === "guided" || fr.mode === "free") conn.mode = fr.mode;
      onFrame(fr);
    };
    ws.onclose = () => {
      conn.tries += 1;
      const wait = Math.min(15, 2 ** Math.min(conn.tries, 4));
      connBanner("Lost the connection to the engine.", wait);
    };
  }
  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  function seen(what) { send({ type: "seen", what }); }          // anonymous usage count for the team, nothing personal
  function currentSpeed() { const b = $(".pb-speed .on"); return b ? +b.dataset.v : 1; }

  // ------------------------------------------------------------ evaluation tab
  async function loadEval() {
    evalLoaded = true;
    const [bm, cfg, pf] = await Promise.all([
      fetch("/api/benchmark").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetch("/api/config").then((r) => r.json()).catch(() => null),
      fetch("/api/perf").then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
    renderSensorValue();
    renderSimpleResults(bm, pf);
    if (pf) {
      const tile = (v, l) => `<div><b>${v}</b><span>${l}</span></div>`;
      $("#perf").innerHTML = [
        tile(`${pf.engine_step_ms.mean.toFixed(2)} ms`, "per update (mean)"),
        tile(`${pf.engine_step_ms.p99.toFixed(2)} ms`, "per update (99th percentile)"),
        tile(`${Math.round(pf.realtime_headroom_x)}×`, "faster than real time"),
        tile(`~${pf.homes_per_cpu_core_realtime}`, "homes per CPU core, live"),
        tile(`${pf.model_file_mb} MB`, `all models · ${(pf.model_parameters / 1000).toFixed(0)}k parameters`),
        tile(`${Math.round(pf.process_peak_rss_mb)} MB`, "whole process memory"),
      ].join("");
      $("#perf-hw").textContent = `measured on ${pf.hardware.machine}, Python ${pf.hardware.python}, 1 thread`;
      $("#perf-note").textContent = "Engine only (health, fusion, reconstruction, provenance, alerts) over a 1000 s episode with cascading failures. "
        + "Inference needs nothing but numpy and about 1 MB of weights, small enough for an edge hub in the home; one server core can follow hundreds of homes.";
    } else {
      $("#perf-panel").classList.add("hidden");
    }
    if (!bm) { $("#kpis").innerHTML = '<div class="panel">Benchmark not generated yet — run <code>python -m anumaan.benchmark</code>.</div>'; return; }
    const H = bm.headline;
    const pct = (v) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
    const CI = bm.headline_ci95 || {};
    const FC = bm.fall_counts_under_faults || {};
    const LAT = bm.fall_latency_anumaan;
    const range = (ci, f) => (ci ? `95% range ${f(ci[0])}–${f(ci[1])}` : "");
    const p1n = (v) => `${(v * 100).toFixed(1)}`;
    const MEANS_K = {
      "Situation accuracy under faults": "how often it knew what she was doing while sensors were broken",
      "Falls detected (≤10 s) under faults": "real falls that got an alert within 10 seconds",
      "False fall alarms per hour": "alerts with no fall: lower means the family keeps trusting it",
      "Inference shown as observation": "guesses or stale data passed off as live: should be near zero",
      "Calibration error (ECE, lower is better)": "gap between how sure it says it is and how often it is right",
      "90% uncertainty bands hit truth": "when it draws a 90% circle around her, she really is inside it about 90% of the time",
    };
    const kpi = (label, main, ci, cmp) => `<div class="kpi"><div class="k-label">${label}</div><div class="k-main">${main}</div>${ci ? `<div class="k-ci">${ci}</div>` : ""}${MEANS_K[label] ? `<div class="k-means">${MEANS_K[label]}</div>` : ""}<div class="k-cmp">${cmp}</div></div>`;
    const ciOf = (k, m = "anumaan") => (CI[k] ? CI[k][m] : null);
    const fa = FC.anumaan, fs = FC.standard_zero_fill;
    $("#kpis").innerHTML = [
      kpi("Situation accuracy under faults", pct(H.accuracy_under_faults.anumaan),
        range(ciOf("accuracy_under_faults"), (v) => `${p1n(v)}`) + (ciOf("accuracy_under_faults") ? "%" : ""),
        `Dropout-trained <b>${pct(H.accuracy_under_faults.dropout_trained)}</b> · standard ML <b>${pct(H.accuracy_under_faults.standard_zero_fill)}</b> · camera-only <b>${pct(H.accuracy_under_faults.camera_only)}</b>`),
      kpi("Falls detected (≤10 s) under faults", fa ? `${fa.detected}/${fa.falls}` : pct(H.fall_recall_under_faults.anumaan),
        fa ? `exact 95% range ${p1n(fa.exact_ci95[0])}–${p1n(fa.exact_ci95[1])}%` + (LAT ? (LAT.max_s === 0 ? " · every alert in the same 0.5 s update as the impact" : ` · alert within ${LAT.max_s} s`) : "") : "",
        fs ? `Dropout-trained <b>${FC.dropout_trained.detected}/${FC.dropout_trained.falls}</b> · standard ML <b>${fs.detected}/${fs.falls}</b> · camera-only <b>${FC.camera_only.detected}/${FC.camera_only.falls}</b>`
           : `Standard ML <b>${pct(H.fall_recall_under_faults.standard_zero_fill)}</b>`),
      kpi("False fall alarms per hour", H.false_alarms_per_hour_under_faults.anumaan.toFixed(2),
        range(ciOf("false_alarms_per_hour_under_faults"), (v) => v.toFixed(2)),
        `Dropout-trained <b>${H.false_alarms_per_hour_under_faults.dropout_trained.toFixed(1)}</b> · standard ML <b>${H.false_alarms_per_hour_under_faults.standard_zero_fill.toFixed(1)}</b> · last-value hold <b>${H.false_alarms_per_hour_under_faults.last_value_hold.toFixed(1)}</b>`),
      kpi("Inference shown as observation", pct(H.false_observation_rate.anumaan), "",
        `Last-value hold <b>${pct(H.false_observation_rate.last_value_hold)}</b> · standard ML <b>${pct(H.false_observation_rate.standard_zero_fill)}</b>`),
      kpi("Calibration error (ECE, lower is better)", H.ece_under_faults.anumaan.toFixed(3),
        range(ciOf("ece_under_faults"), (v) => v.toFixed(3)),
        `Dropout-trained <b>${H.ece_under_faults.dropout_trained.toFixed(3)}</b> · standard ML <b>${H.ece_under_faults.standard_zero_fill.toFixed(3)}</b>`),
      kpi("90% uncertainty bands hit truth", pct(H.interval90_coverage),
        CI.interval90_coverage ? `95% range ${p1n(CI.interval90_coverage[0])}–${p1n(CI.interval90_coverage[1])}%` : "",
        `target 90% · reconstructed camera position during outages`),
    ].join("");
    if (bm.ci_method) $("#kpi-note").textContent = `Ranges: ${bm.ci_method}; fall counts use an exact binomial interval. All ${Object.keys(bm.results).length - 1} failure scenarios, ${bm.config.episodes_per_scenario} held-out episodes each (${(Object.keys(bm.results).length - 1) * bm.config.episodes_per_scenario} runs, ${bm.fall_counts_under_faults.anumaan.falls} falls; a fall that would have happened while she was out of the room is skipped).`;
    const scen = Object.keys(bm.results);
    const table = (metric, title, better, fmt, note) => {
      const vals = scen.map((s) => bm.methods.map((m) => bm.results[s][m][metric]));
      const rows = bm.methods.map((m, mi) => {
        const cells = scen.map((s, si) => {
          const v = vals[si][mi];
          const col = vals[si].filter((x) => x != null);
          const best = v != null && (better === "max" ? v === Math.max(...col) : v === Math.min(...col));
          const mx = Math.max(...col, 1e-9);
          return `<td class="v ${best ? "best" : ""}">${v == null ? "—" : fmt(v)}<div class="cellbar"><i style="width:${v == null ? 0 : Math.max(2, (v / mx) * 100)}%"></i></div></td>`;
        }).join("");
        return `<tr class="${m === "anumaan" ? "ours" : ""}"><td class="mname">${bm.method_labels[m]}</td>${cells}</tr>`;
      }).join("");
      return `<section class="panel"><div class="panel-head"><h2>${title}</h2><span class="hint">${note}</span></div>${MEANS_T[metric] ? `<p class="means">${MEANS_T[metric]}</p>` : ""}<div class="etable-wrap"><table class="etable"><tr><th>Method</th>${scen.map((s) => `<th>${bm.scenarios[s].label}</th>`).join("")}</tr>${rows}</table></div></section>`;
    };
    const p1 = (v) => `${(v * 100).toFixed(1)}%`;
    const MEANS_T = {
      accuracy: "In plain words: how often it was right about what she was doing (walking, cooking, resting, fallen…), checked every half second.",
      fall_recall: "In plain words: of the real falls, how many got an alert within 10 seconds.",
      false_alarms_per_hour: "In plain words: how often it would wake the family for nothing. Lower keeps them trusting the alerts.",
      false_observation_rate: "In plain words: while a sensor was off or frozen, how often its old or missing data was still shown as if it were live.",
      position_error_m: "In plain words: when it shows where she is, how many metres off that is on average.",
      position_coverage: "In plain words: how much of the time it can show where she is at all. “Sensor unavailable” systems drop to zero when the camera fails.",
    };
    $("#eval-tables").innerHTML = [
      table("accuracy", "Situation accuracy", "max", p1, "higher is better"),
      table("fall_recall", "Fall detection within 10 s", "max", p1, "higher is better · one real fall per episode"),
      table("false_alarms_per_hour", "False fall alarms per hour", "min", (v) => v.toFixed(2), "lower is better"),
      table("false_observation_rate", "Offline/frozen data presented as a live observation", "min", p1, "lower is better"),
      table("position_error_m", "Position error (m) when a position is reported", "min", (v) => v.toFixed(2), "lower is better"),
      table("position_coverage", "Share of time a position is available", "max", p1, "higher is better"),
    ].join("");
    $("#method-notes").innerHTML = [
      ["Standard ML (zero-fill)", "One classifier on all sensors concatenated, HMM-smoothed. Missing sensors become zeros. The typical 'train on complete data' system."],
      ["Last-value hold", "Same model, but a missing sensor's last packet is replayed. Keeps running, silently presenting stale data as current."],
      ["Trained with missing sensors (modality dropout)", "The usual modern fix: the same kind of classifier, trained with whole sensors randomly switched off and told which ones are missing. Copes well when a sensor disappears, but has no health monitor, so a frozen, dark or noisy sensor still counts as present."],
      ["Camera-only system", "Camera classifier + HMM. When the camera fails it reports 'sensor unavailable'."],
      ["Anumaan w/o health monitor", "Ablation: Anumaan fusion with availability-only weights. Shows what the trust estimator adds against noisy, frozen and drifting sensors."],
      ["Anumaan (full)", "Health & trust, trust-weighted IO-HMM fusion, cross-modal reconstruction with calibrated uncertainty, provenance tags, self-check on reconnect."],
    ].map(([t, d]) => `<div><b>${t}</b><br>${d}</div>`).join("");
  }

  // ------------------------------------------------------------ helpers / wiring
  function pctUI(p) { return p > 0.995 ? ">99%" : `${Math.round(p * 100)}%`; }
  function fmtT(t) { const m = Math.floor(t / 60), s = (t % 60).toFixed(0).padStart(2, "0"); return `${m}:${s}`; }
  function esc(s) { return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }

  function wire() {
    $$(".tab").forEach((t) => t.addEventListener("click", () => {
      $$(".tab").forEach((x) => x.classList.toggle("active", x === t));
      $$(".tabpane").forEach((p) => p.classList.toggle("active", p.id === `tab-${t.dataset.tab}`));
      if (t.dataset.tab === "eval" && !evalLoaded) loadEval();
      if (t.dataset.tab !== "live") seen(`opened_${t.dataset.tab}`);
      if (t.dataset.tab === "live") drawTimeline();
    }));
    $("#btn-guided").addEventListener("click", () => { storyReset(); send({ type: "guided" }); });
    $("#btn-free").addEventListener("click", () => { storyReset(); send({ type: "free" }); });
    const setView = (v) => {
      document.body.classList.toggle("view-simple", v === "simple");
      document.body.classList.toggle("view-expert", v === "expert");
      $$("#view button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
      try { localStorage.setItem("anumaan-view", v); } catch (e) { /* storage unavailable */ }
      if (v === "expert") requestAnimationFrame(drawTimeline);
    };
    $$("#view button").forEach((b) => b.addEventListener("click", () => { if (b.dataset.v === "expert") seen("view_expert"); }));
    $$("#view button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.v)));
    $("#btn-eval-expert").addEventListener("click", () => { setView("expert"); window.scrollTo({ top: 0, behavior: "smooth" }); });
    let savedView = "simple";
    try { savedView = localStorage.getItem("anumaan-view") || "simple"; } catch (e) { /* storage unavailable */ }
    setView(savedView);
    const chaos = () => { if (frame && frame.mode === "guided") storyReset(); send({ type: "chaos" }); };
    $("#btn-chaos").addEventListener("click", chaos);
    $("#btn-chaos-again").addEventListener("click", chaos);
    $("#btn-continue").addEventListener("click", continueStory);
    document.addEventListener("keydown", (e) => {
      if (!held || !(e.key === " " || e.key === "ArrowRight" || e.key === "Enter")) return;
      if (e.target.closest && e.target.closest("input, textarea")) return;
      e.preventDefault();
      continueStory();
    });
    $("#se-close").addEventListener("click", () => $("#story-end").classList.add("hidden"));
    $("#se-replay").addEventListener("click", () => { storyReset(); send({ type: "guided" }); });
    $("#se-free").addEventListener("click", () => { storyReset(); send({ type: "free" }); });
    $("#se-eval").addEventListener("click", () => { $("#story-end").classList.add("hidden"); $('.tab[data-tab="eval"]').click(); });
    $("#story-end").addEventListener("click", (e) => { if (e.target.id === "story-end") e.currentTarget.classList.add("hidden"); });
    const speedBtns = $$(".pb-speed button");
    speedBtns.forEach((b) => b.addEventListener("click", () => {
      speedBtns.forEach((x) => x.classList.toggle("on", x.dataset.v === b.dataset.v));
      send({ type: "speed", value: +b.dataset.v });
    }));
    const setPaused = (p) => {
      paused = p;
      send({ type: "pause", value: paused });
      const pb = $("#pb-play");
      pb.querySelector(".pb-ico").textContent = paused ? "▶" : "❚❚";
      pb.querySelector(".pb-lbl").textContent = paused ? "Play" : "Pause";
      pb.setAttribute("aria-label", paused ? "Play" : "Pause");
      pb.classList.toggle("is-paused", paused);
    };
    $("#pb-play").addEventListener("click", () => setPaused(!paused));
    $("#pb-continue").addEventListener("click", continueStory);
    document.addEventListener("keydown", (e) => {
      if ((e.key === "p" || e.key === "P") && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) setPaused(!paused);
    });
    $("#truth-toggle").addEventListener("change", (e) => { document.body.classList.toggle("show-truth", e.target.checked); drawTimeline(); });
    $$(".events button").forEach((b) => b.addEventListener("click", () => send({ type: "event", name: b.dataset.ev, zone: b.dataset.zone })));
    $("#btn-reconnect").addEventListener("click", () => { conn.tries = 0; connect(conn.mode); });
    $("#btn-audit").addEventListener("click", exportAudit);
    $("#btn-summary").addEventListener("click", () => { if (frame) showSummary(); });
    $("#sum-close").addEventListener("click", () => $("#sum-modal").classList.add("hidden"));
    $("#sum-chaos").addEventListener("click", () => { $("#sum-modal").classList.add("hidden"); $("#btn-chaos").click(); });
    $("#sum-modal").addEventListener("click", (e) => { if (e.target.id === "sum-modal") e.currentTarget.classList.add("hidden"); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("#sum-modal").classList.add("hidden"); $("#story-end").classList.add("hidden"); } });
    $("#ph-esc").addEventListener("click", (e) => {
      if (e.target.id === "esc-ack" && phone.esc && frame) { phone.esc.ack = frame.t; renderEscalation(frame.t); announce("Escalation stopped: family member is on the way."); }
    });
    $("#btn-theme").addEventListener("click", () => {
      const root = document.documentElement;
      const dark = root.dataset.theme !== "dark";
      if (dark) root.dataset.theme = "dark"; else delete root.dataset.theme;
      try { localStorage.setItem("anumaan-theme", dark ? "dark" : "light"); } catch (e) { /* storage unavailable */ }
      readTheme();
      if (frame) { updateSensors(frame); updateSituation(frame); drawTimeline(); }
    });
    const onScroll = () => document.body.classList.toggle("scrolled", window.scrollY > 60);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    const setTopbarH = () => document.documentElement.style.setProperty("--topbar-h", `${$(".topbar").offsetHeight}px`);
    setTopbarH();
    window.addEventListener("resize", () => { setTopbarH(); if (frame) drawTimeline(); });
    fetch("/api/health").then((r) => r.json()).then((h) => { $("#ver").textContent = `v${h.version}`; }).catch(() => {});
    fetch("/api/config").then((r) => r.json()).then((c) => { if (c.room && c.room.zones) ZONES_M = c.room.zones; }).catch(() => {});
    renderPhoneNotes();
  }

  readTheme();
  buildSensorCards();
  buildProbBars();
  wire();
  connect(new URLSearchParams(location.search).get("mode") || "guided");
  requestAnimationFrame(animate);
})();
