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
  const MOD_LABEL = { camera: "Camera", audio: "Microphone", vibration: "Floor vibration", ambient: "Ambient sensors" };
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

  const PROV = {
    observed: ["obs", "OBSERVED"], observed_low_trust: ["low", "LOW TRUST"],
    inferred: ["inf", "INFERRED"], unavailable: ["na", "UNAVAILABLE"],
  };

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
      $$(`#faults-${m} button`).forEach((b) => b.classList.toggle("active", b.dataset.mode === mode && mode !== "ok"));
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
  function drawRoom(now) {
    const c = $("#room");
    const { ctx, w, h } = fit(c, 5 / 6);
    const k = w / 6; // px per metre
    const P = (x, y) => [x * k, y * k];
    ctx.clearRect(0, 0, w, h);
    // floor
    ctx.fillStyle = C.floor;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) { ctx.beginPath(); ctx.moveTo(i * k, 0); ctx.lineTo(i * k, h); ctx.stroke(); }
    for (let i = 1; i < 5; i++) { ctx.beginPath(); ctx.moveTo(0, i * k); ctx.lineTo(w, i * k); ctx.stroke(); }
    // furniture
    const furn = (x, y, fw, fh, label, col) => {
      rr(ctx, x * k, y * k, fw * k, fh * k, 8);
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = C.furnStroke; ctx.stroke();
      ctx.fillStyle = C.label; ctx.font = `600 ${Math.max(10, k * 0.13)}px Inter, sans-serif`;
      ctx.textAlign = "center"; ctx.fillText(label, (x + fw / 2) * k, (y + fh / 2) * k + 4);
    };
    furn(0.26, 0.15, 1.4, 1.9, "BED", C.furn);
    furn(0.3, 4.12, 1.8, 0.7, "SOFA", C.furn);
    furn(4.15, 0.1, 1.75, 0.55, "KITCHEN", C.furn);
    ctx.beginPath(); ctx.arc(3.72 * k, 3.1 * k, 0.42 * k, 0, Math.PI * 2);
    ctx.fillStyle = C.furn; ctx.fill(); ctx.strokeStyle = C.furnStroke; ctx.stroke();
    // door
    ctx.strokeStyle = C.wall; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(6 * k, 4.1 * k, 0.8 * k, Math.PI / 2, Math.PI); ctx.stroke();
    ctx.fillStyle = C.label; ctx.font = `600 ${Math.max(10, k * 0.12)}px Inter, sans-serif`; ctx.fillText("DOOR", 5.55 * k, 4.75 * k);
    // walls
    ctx.strokeStyle = C.wall; ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);

    const fr = frame;
    if (!fr) return;
    const st = fr.sensors;
    // camera FOV + sensor glyphs
    const camS = st.camera.status;
    const [cx, cy] = P(3, 0.08);
    if (camS !== "OFFLINE") {
      const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, 5.2 * k);
      const base = camS === "LIVE" ? OBS : camS === "STUCK" ? STATUS_COLOR.STUCK : STATUS_COLOR.DEGRADED;
      let a = camS === "LIVE" ? 0.12 : 0.09;
      if (fr.faults.camera === "dark") a *= 0.4 + 0.6 * Math.random();
      g.addColorStop(0, rgba(base, a)); g.addColorStop(1, rgba(base, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(-0.5 * k, 5 * k); ctx.lineTo(6.5 * k, 5 * k); ctx.closePath(); ctx.fill();
    }
    const glyph = (m, x, y, label) => {
      const s = st[m].status;
      const col = STATUS_COLOR[s];
      ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = C.glyphBg; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = col; ctx.stroke();
      if (s === "OFFLINE" || s === "STUCK") {
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4); ctx.stroke();
      } else { ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill(); }
      ctx.fillStyle = C.muted; ctx.font = `600 10px Inter, sans-serif`;
      ctx.textAlign = x < 40 ? "left" : x > w - 40 ? "right" : "center";
      ctx.fillText(label, x < 40 ? x - 6 : x > w - 40 ? x + 6 : x, y + 22);
    };
    glyph("camera", cx, cy + 6, "camera");
    glyph("audio", ...P(0.12, 2.6), "mic");
    glyph("ambient", ...P(5.88, 2.4), "ambient");
    const vs = st.vibration.status;
    [[0.5, 3.0], [5.5, 3.2], [3.0, 4.7], [2.6, 1.7]].forEach(([x, y]) => {
      const [px, py] = P(x, y);
      ctx.fillStyle = STATUS_COLOR[vs]; ctx.globalAlpha = 0.8;
      ctx.fillRect(px - 4, py - 4, 8, 8); ctx.globalAlpha = 1;
    });

    // trail
    trail.forEach((p, i) => {
      const a = (i / trail.length) * 0.5;
      ctx.beginPath(); ctx.arc(p.x * k, p.y * k, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = rgba(p.prov === "observed" ? OBS : INF, a); ctx.fill();
    });

    const pos = fr.position;
    const present = pos.present >= 0.5;
    // truth marker
    if (document.body.classList.contains("show-truth") && fr.truth.state !== "empty") {
      const [tx, ty] = P(fr.truth.x_m, fr.truth.y_m);
      if (present && pos.provenance === "inferred" && disp.init) {
        ctx.setLineDash([3, 4]); ctx.strokeStyle = rgba(C.truth, 0.4); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(disp.x * k, disp.y * k); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = C.truth; ctx.fillRect(-5, -5, 10, 10); ctx.restore();
      ctx.fillStyle = C.text; ctx.font = "600 10px Inter, sans-serif"; ctx.textAlign = "center";
      ctx.fillText("truth", tx, ty - 10);
    }
    if (!present) {
      ctx.fillStyle = C.muted; ctx.font = `600 ${Math.max(12, k * 0.15)}px Inter, sans-serif`; ctx.textAlign = "center";
      ctx.fillText(`Nobody home · ${Math.round((1 - pos.present) * 100)}%`, 3 * k, 2.6 * k);
      return;
    }
    if (!disp.init) return;
    const px = disp.x * k, py = disp.y * k;
    const inferred = pos.provenance === "inferred";
    const cam = st.camera;
    const pf = inferred ? (cam.inferred ? cam.inferred.mean : null) : cam.observed;
    const post = pf ? posture(pf) : "standing";
    // uncertainty halo
    if (inferred) {
      const rx = Math.max(1.645 * pos.sx_m * k, 10), ry = Math.max(1.645 * pos.sy_m * k, 10);
      ctx.beginPath(); ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgba(INF, 0.10); ctx.fill();
      ctx.setLineDash([6, 5]); ctx.strokeStyle = rgba(INF, 0.8); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    }
    // fall pulse
    if (fr.fall_alert.active) {
      const r = 18 + 10 * (0.5 + 0.5 * Math.sin(now / 180));
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(CRIT, 0.85); ctx.lineWidth = 3; ctx.stroke();
    }
    // body by posture
    ctx.save(); ctx.translate(px, py);
    const col = inferred ? INF : OBS;
    ctx.lineWidth = 2.5;
    if (inferred) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    if (post === "lying") ctx.ellipse(0, 0, 17, 7, 0.3, 0, Math.PI * 2);
    else if (post === "sitting") rr(ctx, -9, -9, 18, 18, 5);
    else ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fillStyle = inferred ? rgba(INF, 0.22) : col;
    ctx.fill(); ctx.strokeStyle = inferred ? INF : C.panel; ctx.stroke(); ctx.setLineDash([]);
    if (!inferred) { ctx.shadowColor = OBS; ctx.shadowBlur = 16; ctx.beginPath(); ctx.arc(0, 0, 3, 0, Math.PI * 2); ctx.fillStyle = C.panel; ctx.fill(); }
    ctx.restore();
    // tag
    const tag = inferred ? `INFERRED ±${(1.645 * (pos.sx_m + pos.sy_m) / 2).toFixed(1)} m` : "OBSERVED";
    ctx.font = "800 10px Inter, sans-serif";
    const tw = ctx.measureText(tag).width + 12;
    const tx0 = Math.min(Math.max(px - tw / 2, 4), w - tw - 4), ty0 = py + 22 > h - 22 ? py - 40 : py + 20;
    rr(ctx, tx0, ty0, tw, 18, 5);
    ctx.fillStyle = inferred ? C.infBg : C.obsBg; ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 1; if (inferred) ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.textAlign = "left"; ctx.fillText(tag, tx0 + 6, ty0 + 12.5);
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
      : s.basis === "observed" ? "OBSERVED · camera-confirmed" : "INFERRED";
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
    b.textContent = inferred ? "INFERRED" : "OBSERVED";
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
    if (fr.t < lastT) { history = []; alerts = []; trail = []; audit = []; phoneReset(); storyReset(); $("#alert-list").innerHTML = ""; $("#recal-list").innerHTML = ""; disp.init = false; }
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
    updateCaption(fr);
    $("#clock").textContent = `t = ${fr.t.toFixed(1)} s`;
    trackStory(fr);
    updateCompare(fr);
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
    const ch = guided ? fr.chapter : null;
    held = !!(guided && fr.hold);
    const tag = $("#caption-tag");
    tag.textContent = held ? "YOUR TURN" : ch ? `CHAPTER ${ch.n}/${ch.of}` : guided ? "GUIDED DEMO" : "FREE MODE";
    tag.className = "caption-tag" + (held ? " hold" : guided ? "" : " free");
    $("#caption-chapter").textContent = ch ? ch.title : "";
    $("#caption-text").textContent = held ? fr.hold.text : (fr.caption || "");
    $("#caption-bar").classList.toggle("held", held);
    $("#btn-continue").classList.toggle("hidden", !held);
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
    $("#caption-bar").classList.remove("held");
    $("#tab-live").classList.remove("spotlight");
    $$("#tab-live [data-spot]").forEach((el) => el.classList.remove("spot"));
    send({ type: "continue" });
  }

  // ------------------------------------------------------------ side-by-side with a typical camera monitor
  function updateCompare(fr) {
    const s = fr.situation, fa = fr.fall_alert, bl = fr.baseline, blind = fr.coverage && fr.coverage.blind;
    const tag = (cls, txt) => `<span class="badge ${cls}">${txt}</span>`;
    // Anumaan
    $("#cmp-us-state").innerHTML = blind
      ? `No sensor coverage ${tag("na", "unavailable")}`
      : `${STATE_LABEL[s.state]} ${s.basis === "observed" ? tag("obs", "seen") : tag("inf", "estimated")}`;
    const ua = $("#cmp-us-alert");
    if (fa.active) {
      const inf = fa.basis !== "observed";
      ua.className = "cmp-alert crit";
      ua.textContent = inf ? "⚠ Fall suspected · asking someone to check" : "⚠ Fall confirmed · family alerted";
    } else if (blind) { ua.className = "cmp-alert crit"; ua.textContent = "⚠ Can't sense the home · asking someone to check"; }
    else { ua.className = "cmp-alert"; ua.textContent = "No alerts"; }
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
      $("#se-bench-t").textContent = `falls caught in testing with sensors failing (standard ML ${fc.standard_zero_fill.detected}/${fc.standard_zero_fill.falls} · camera-only ${fc.camera_only.detected}/${fc.camera_only.falls})`;
    } catch (e) { $("#se-bench").textContent = "—"; }
  }

  // ------------------------------------------------------------ caregiver phone
  // Turns engine output into what a family member would actually receive: few messages, plain words,
  // and an honest "seen" vs "estimated" on every one. Sensor faults alone never ping the phone.
  const RESIDENT = "Mum";
  let ZONES_M = { bed: [0.96, 1.1], sofa: [1.2, 4.0], kitchen: [5.04, 1.0], door: [5.64, 4.6], table: [3.72, 3.1] };
  const ZONE_PLACE = { bed: "in the bedroom", sofa: "in the living room", kitchen: "in the kitchen", door: "near the front door", table: "by the dining table" };
  const STATE_PHRASE = {
    empty: "Nobody is home", walking: `${RESIDENT} is moving around`, sitting: `${RESIDENT} is sitting`,
    cooking: `${RESIDENT} is cooking`, resting: `${RESIDENT} is resting in bed`, fallen: `${RESIDENT} may be on the floor`,
  };
  const SHORT = { camera: "Camera", audio: "Mic", vibration: "Floor sensor", ambient: "Room sensor" };
  let phone = { notes: [], lastSeen: null };

  // lower-case a phrase for mid-sentence use without lower-casing the resident's name
  const lc = (p) => (p.startsWith(RESIDENT) ? p : p[0].toLowerCase() + p.slice(1));
  function phoneReset() { phone = { notes: [], lastSeen: null }; renderPhoneNotes(); }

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
  function connect(mode) {
    if (ws) { ws.onclose = null; ws.close(); }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws?mode=${mode || "guided"}`);
    ws.onopen = () => { $("#conn").classList.add("hidden"); send({ type: "speed", value: currentSpeed() }); };
    ws.onmessage = (ev) => onFrame(JSON.parse(ev.data));
    ws.onclose = () => $("#conn").classList.remove("hidden");
  }
  function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  function currentSpeed() { const b = $("#speed .on"); return b ? +b.dataset.v : 1; }

  // ------------------------------------------------------------ evaluation tab
  async function loadEval() {
    evalLoaded = true;
    const [bm, cfg, pf] = await Promise.all([
      fetch("/api/benchmark").then((r) => r.ok ? r.json() : null).catch(() => null),
      fetch("/api/config").then((r) => r.json()).catch(() => null),
      fetch("/api/perf").then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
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
    const kpi = (label, main, ci, cmp) => `<div class="kpi"><div class="k-label">${label}</div><div class="k-main">${main}</div>${ci ? `<div class="k-ci">${ci}</div>` : ""}<div class="k-cmp">${cmp}</div></div>`;
    const ciOf = (k, m = "anumaan") => (CI[k] ? CI[k][m] : null);
    const fa = FC.anumaan, fs = FC.standard_zero_fill;
    $("#kpis").innerHTML = [
      kpi("Situation accuracy under faults", pct(H.accuracy_under_faults.anumaan),
        range(ciOf("accuracy_under_faults"), (v) => `${p1n(v)}`) + (ciOf("accuracy_under_faults") ? "%" : ""),
        `Standard ML <b>${pct(H.accuracy_under_faults.standard_zero_fill)}</b> · camera-only <b>${pct(H.accuracy_under_faults.camera_only)}</b>`),
      kpi("Falls detected (≤10 s) under faults", fa ? `${fa.detected}/${fa.falls}` : pct(H.fall_recall_under_faults.anumaan),
        fa ? `exact 95% range ${p1n(fa.exact_ci95[0])}–${p1n(fa.exact_ci95[1])}%` + (LAT ? (LAT.max_s === 0 ? " · every alert in the same 0.5 s update as the impact" : ` · alert within ${LAT.max_s} s`) : "") : "",
        fs ? `Standard ML <b>${fs.detected}/${fs.falls}</b> · camera-only <b>${FC.camera_only.detected}/${FC.camera_only.falls}</b>`
           : `Standard ML <b>${pct(H.fall_recall_under_faults.standard_zero_fill)}</b>`),
      kpi("False fall alarms per hour", H.false_alarms_per_hour_under_faults.anumaan.toFixed(2),
        range(ciOf("false_alarms_per_hour_under_faults"), (v) => v.toFixed(2)),
        `Standard ML <b>${H.false_alarms_per_hour_under_faults.standard_zero_fill.toFixed(1)}</b> · last-value hold <b>${H.false_alarms_per_hour_under_faults.last_value_hold.toFixed(1)}</b>`),
      kpi("Inference shown as observation", pct(H.false_observation_rate.anumaan), "",
        `Last-value hold <b>${pct(H.false_observation_rate.last_value_hold)}</b> · standard ML <b>${pct(H.false_observation_rate.standard_zero_fill)}</b>`),
      kpi("Calibration error (ECE, lower is better)", H.ece_under_faults.anumaan.toFixed(3),
        range(ciOf("ece_under_faults"), (v) => v.toFixed(3)),
        `Standard ML <b>${H.ece_under_faults.standard_zero_fill.toFixed(3)}</b>`),
      kpi("90% uncertainty bands hit truth", pct(H.interval90_coverage),
        CI.interval90_coverage ? `95% range ${p1n(CI.interval90_coverage[0])}–${p1n(CI.interval90_coverage[1])}%` : "",
        `target 90% · reconstructed camera position during outages`),
    ].join("");
    if (bm.ci_method) $("#kpi-note").textContent = `Ranges: ${bm.ci_method}; fall counts use an exact binomial interval. All seven failure scenarios, ${bm.config.episodes_per_scenario} held-out episodes each.`;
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
      return `<section class="panel"><div class="panel-head"><h2>${title}</h2><span class="hint">${note}</span></div><div class="etable-wrap"><table class="etable"><tr><th>Method</th>${scen.map((s) => `<th>${bm.scenarios[s].label}</th>`).join("")}</tr>${rows}</table></div></section>`;
    };
    const p1 = (v) => `${(v * 100).toFixed(1)}%`;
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
      if (t.dataset.tab === "live") drawTimeline();
    }));
    $("#btn-guided").addEventListener("click", () => { storyReset(); send({ type: "guided" }); });
    $("#btn-free").addEventListener("click", () => { storyReset(); send({ type: "free" }); });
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
    $$("#speed button").forEach((b) => b.addEventListener("click", () => {
      $$("#speed button").forEach((x) => x.classList.toggle("on", x === b));
      send({ type: "speed", value: +b.dataset.v });
    }));
    $("#btn-pause").addEventListener("click", () => {
      paused = !paused;
      send({ type: "pause", value: paused });
      $("#btn-pause").textContent = paused ? "▶" : "❚❚";
    });
    $("#truth-toggle").addEventListener("change", (e) => { document.body.classList.toggle("show-truth", e.target.checked); drawTimeline(); });
    $$(".events button").forEach((b) => b.addEventListener("click", () => send({ type: "event", name: b.dataset.ev, zone: b.dataset.zone })));
    $("#btn-reconnect").addEventListener("click", () => connect("guided"));
    $("#btn-audit").addEventListener("click", exportAudit);
    $("#btn-theme").addEventListener("click", () => {
      const root = document.documentElement;
      const dark = root.dataset.theme !== "dark";
      if (dark) root.dataset.theme = "dark"; else delete root.dataset.theme;
      try { localStorage.setItem("anumaan-theme", dark ? "dark" : "light"); } catch (e) { /* storage unavailable */ }
      readTheme();
      if (frame) { updateSensors(frame); updateSituation(frame); drawTimeline(); }
    });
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
