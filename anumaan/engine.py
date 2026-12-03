"""Anumaan inference engine.

Per tick:
  1. consistency check  - reconstruct each sensor from the *other trusted* sensors
  2. health             - status + trust per sensor (see health.py)
  3. recalibration      - when a sensor returns, grade the inferences made during the outage
  4. fusion             - trust-weighted product of experts x temporal prior (HMM forward step)
  5. reconstruction     - "ghost" readings for untrusted / missing sensors, with uncertainty
  6. provenance         - every value is tagged observed / observed_low_trust / inferred / unavailable
  7. alerts             - safety alerts state whether they rest on observation or inference

Reconstructions are *never* fed back into fusion as evidence: that would let the
system grow confident from its own guesses.
"""
from __future__ import annotations

from typing import Dict, List, Optional

import numpy as np

from .config import DT, FEATURES, IDX, MODALITIES, MODALITY_LABELS, ROOM_H_M, ROOM_W_M, S, STATE_LABELS, STATES
from .health import HealthReport, SensorHealth
from .models import ModelBundle

TRUST_FOR_EVIDENCE = 0.5   # a sensor must be at least this trusted to vouch for others
TRUST_OBSERVED = 0.6       # below this a fresh reading is shown as "observed (low trust)"
FALL_ON, FALL_OFF = 0.6, 0.2
TRUST_FOR_COVERAGE = 0.25  # below this on every sensor, the engine is effectively blind
BLIND_AFTER_TICKS = 2      # 1 s without any usable sensor before raising "no coverage"
POSTURES = ["standing", "sitting", "lying"]


def pct(p: float) -> str:
    """Never claim certainty: posteriors above 99.5% display as '>99%'."""
    return ">99%" if p > 0.995 else f"{p:.0%}"


def _cues(m: str, v: np.ndarray) -> List[str]:
    f = dict(zip(FEATURES[m], v))
    c = []
    if m == "camera":
        if f["presence"] < 0.4:
            c.append("nobody in view")
        else:
            c.append(f"person {POSTURES[int(np.argmax([f['standing'], f['sitting'], f['lying']]))]}")
            if f["motion"] > 0.4:
                c.append("moving")
    elif m == "audio":
        if f["impact"] > 0.5:
            c.append("impact thud")
        if f["appliance"] > 0.5:
            c.append("appliance sounds")
        if f["footsteps"] > 0.45:
            c.append("footsteps")
        if f["speech"] > 0.5:
            c.append("speech / TV")
        if not c:
            c.append("quiet")
    elif m == "vibration":
        if f["impact"] > 0.5:
            c.append("heavy floor impact")
        elif f["cadence"] > 0.4:
            c.append("walking gait")
        elif f["energy"] > 0.12:
            c.append("light activity")
        else:
            c.append("no floor movement")
    elif m == "ambient":
        c.append("motion detected" if f["motion"] > 0.5 else "no motion")
        if f["temp"] > 0.45:
            c.append("stove heat")
        if f["co2"] > 0.35:
            c.append("occupied-room CO2")
    return c


class AnumaanEngine:
    def __init__(self, bundle: ModelBundle, use_health: bool = True):
        self.b = bundle
        meta = bundle.meta
        self.tau = float(meta["tau"])
        self.use_health = use_health
        self.log_pi = np.log(bundle.pi)
        self.health = {m: SensorHealth(m, meta["rough_thr"][m], meta["z_thr"][m], DT) for m in MODALITIES}
        self.event = {m: (np.array(e["mean"]), np.array(e["scale"]), np.array(e["w"]), float(e["b"]))
                      for m, e in meta.get("event", {}).items()}
        self.reset()

    def _fall_hazard(self, packets, reports, prev_trust) -> float:
        """Event-aware transition (IO-HMM): trust-weighted noisy-OR of fall-onset detectors.

        A sensor is weighted by the trust it had *before* this reading, so a genuine,
        surprising event cannot discredit the very sensor that witnessed it.
        """
        keep = 1.0
        sources = []
        for m, (mu, sc, w, b0) in self.event.items():
            rep, pkt = reports[m], packets.get(m)
            if rep.fresh and pkt is not None:
                pe = 1.0 / (1.0 + np.exp(-(((pkt - mu) / sc) @ w + b0)))
                contrib = max(rep.trust, prev_trust[m]) * pe
                keep *= 1.0 - contrib
                if contrib > 0.3:
                    sources.append(MODALITY_LABELS[m].split(" (")[0].lower())
        h = 1.0 - keep
        if h > 0.5:
            self.last_impact = {"t": self.t, "sources": sources}
        return h

    def reset(self):
        for h in self.health.values():
            h.__init__(h.m, h.rough_thr, h.z_thr, DT)
        self.t = 0.0
        self.post = self.b.pi.copy()
        self.trust = {m: 1.0 for m in MODALITIES}
        self.last_obs: Dict[str, Optional[np.ndarray]] = {m: None for m in MODALITIES}
        self.last_obs_t: Dict[str, float] = {m: 0.0 for m in MODALITIES}
        self.recon: Dict[str, Optional[tuple]] = {m: None for m in MODALITIES}
        self.online_scale = {m: 1.0 for m in MODALITIES}
        self.reports: List[dict] = []
        self.status = {m: "LIVE" for m in MODALITIES}
        self._alerted_status = {m: "LIVE" for m in MODALITIES}
        self._pending_status = {m: ("LIVE", 0) for m in MODALITIES}
        self.fall_active = False
        self.fall_basis = None
        self._fall_low = 0
        self.blind = False
        self._blind_since = None
        self._uncovered = 0
        self._last_covered = None   # (t, state) when at least one sensor was last usable
        self._alert_id = 0
        self.position = None
        self.provenance = {m: "observed" for m in MODALITIES}
        self.situation_basis = "inferred"
        self.last_impact = None
        self.hazard = 0.0
        self.scorecard ={"outages_verified": 0, "state_correct": 0, "pos_err_sum": 0.0, "pos_n": 0}

    # ------------------------------------------------------------------ helpers
    def _alert(self, level: str, kind: str, text: str, basis: Optional[str] = None, **extra) -> dict:
        self._alert_id += 1
        a = {"id": self._alert_id, "t": round(self.t, 1), "level": level, "kind": kind, "text": text}
        if basis:
            a["basis"] = basis
        a.update(extra)
        return a

    def _trusted_inputs(self, packets, exclude: str, fresh_only=True) -> Dict[str, np.ndarray]:
        out = {}
        for o in MODALITIES:
            if o == exclude:
                continue
            v = packets.get(o)
            if v is not None and self.trust[o] >= TRUST_FOR_EVIDENCE and self.status[o] not in ("STUCK", "OFFLINE"):
                out[o] = v
        return out

    # --------------------------------------------------------------------- step
    def step(self, packets: Dict[str, Optional[np.ndarray]], emit: bool = True) -> Optional[dict]:
        self.t += DT
        b = self.b
        alerts: List[dict] = []
        new_reports: List[dict] = []
        prior = b.A.T @ self.post

        # 1-2. consistency residuals + health
        reports: Dict[str, HealthReport] = {}
        for m in MODALITIES:
            pkt = packets.get(m)
            z = None
            if self.use_health and pkt is not None:
                inputs = self._trusted_inputs(packets, m)
                if inputs:
                    mu, sd = b.reconstruct(m, inputs, prior, None, None)
                    z = float(np.sqrt(np.mean(((pkt - mu) / sd) ** 2)))
            if self.use_health:
                rep = self.health[m].update(pkt, z)
            else:
                rep = HealthReport("LIVE" if pkt is not None else "OFFLINE", 1.0 if pkt is not None else 0.0,
                                   pkt is not None, 0.0, 0.0)
            reports[m] = rep

        # 3. recalibration on reconnect: grade what we inferred during the outage
        cam_probs = None
        for m in MODALITIES:
            rep = reports[m]
            if rep.returned and self.recon[m] is not None:
                mu, sd = self.recon[m]
                pkt = packets[m]
                zf = (pkt - mu) / sd
                z_rms = float(np.sqrt(np.mean(zf ** 2)))
                within = float(np.mean(np.abs(zf) <= 1.645))
                before = self.online_scale[m]
                after = float(np.clip(np.exp(np.log(before) + 0.3 * np.log(max(z_rms, 0.3))), 0.5, 3.0))
                self.online_scale[m] = after
                own = b.classify(m, pkt)
                st_inf, st_obs = STATES[int(np.argmax(self.post))], STATES[int(np.argmax(own))]
                r = {"t": round(self.t, 1), "modality": m, "label": MODALITY_LABELS[m],
                     "outage_s": round(rep.outage_s, 1), "z_rms": round(z_rms, 2),
                     "within_90": round(within, 2), "scale_before": round(before, 2),
                     "scale_after": round(after, 2), "state_inferred": st_inf, "state_observed": st_obs,
                     "state_correct": st_inf == st_obs}
                if m == "camera":
                    err = float(np.hypot((pkt[1] - mu[1]) * ROOM_W_M, (pkt[2] - mu[2]) * ROOM_H_M))
                    r["position_error_m"] = round(err, 2)
                    r["posture_inferred"] = POSTURES[int(np.argmax(mu[3:6]))]
                    r["posture_observed"] = POSTURES[int(np.argmax(pkt[3:6]))]
                    self.scorecard["pos_err_sum"] += err
                    self.scorecard["pos_n"] += 1
                    self.scorecard["outages_verified"] += 1
                    self.scorecard["state_correct"] += int(r["state_correct"])
                new_reports.append(r)
                verdict = "confirmed" if r["state_correct"] else "corrected"
                alerts.append(self._alert(
                    "info", "recalibration",
                    f"{MODALITY_LABELS[m]} back after {rep.outage_s:.0f}s - inference {verdict} "
                    f"({STATE_LABELS[st_inf]} vs observed {STATE_LABELS[st_obs]}); "
                    f"uncertainty scale {before:.2f} -> {after:.2f}"))

        # 4. fusion: trust-weighted product of experts on top of the temporal prior
        loglik = np.zeros(S)
        evidence = []
        prev_trust = dict(self.trust)
        for m in MODALITIES:
            rep = reports[m]
            self.trust[m] = rep.trust
            self.status[m] = rep.status
            pkt = packets.get(m)
            if rep.fresh and pkt is not None:
                p = b.classify(m, pkt)
                if m == "camera":
                    cam_probs = p
                w = self.tau * rep.trust
                loglik += w * (np.log(p) - self.log_pi)
                evidence.append((m, p, rep.trust))
        h = self._fall_hazard(packets, reports, prev_trust)
        self.hazard = h
        if h > 0:
            prior = (1.0 - h) * prior
            prior[IDX["fallen"]] += h
        lp = np.log(np.maximum(prior, 1e-300)) + loglik
        post = np.exp(lp - lp.max())
        post /= post.sum()
        post = 0.9995 * post + 0.0005 / S
        self.post = post

        # 5. reconstruction for sensors we cannot currently trust
        for m in MODALITIES:
            rep = reports[m]
            pkt = packets.get(m)
            if rep.fresh and rep.trust >= TRUST_OBSERVED and rep.status == "LIVE":
                self.last_obs[m] = pkt.copy()
                self.last_obs_t[m] = self.t
                self.recon[m] = None
            else:
                inputs = self._trusted_inputs(packets, m)
                mem = self.last_obs[m]
                age = (self.t - self.last_obs_t[m]) if mem is not None else None
                self.recon[m] = b.reconstruct(m, inputs, post, mem, age, self.online_scale[m])

        # 6. provenance (the core honesty contract)
        for m in MODALITIES:
            rep = reports[m]
            if rep.fresh and rep.status == "LIVE" and rep.trust >= TRUST_OBSERVED:
                self.provenance[m] = "observed"
            elif rep.fresh:
                self.provenance[m] = "observed_low_trust"
            elif self.recon[m] is not None:
                self.provenance[m] = "inferred"
            else:
                self.provenance[m] = "unavailable"

        present = 1.0 - float(post[IDX["empty"]])
        cam = packets.get("camera")
        if self.provenance["camera"] == "observed":
            pos = {"x": float(cam[1]), "y": float(cam[2]), "sx": 0.012, "sy": 0.012, "provenance": "observed"}
        else:
            mu, sd = self.recon["camera"]
            pos = {"x": float(mu[1]), "y": float(mu[2]), "sx": float(sd[1]), "sy": float(sd[2]),
                   "provenance": "inferred"}
        pos["present"] = present
        self.position = pos

        top = int(np.argmax(post))
        cam_ok = self.provenance["camera"] == "observed" and cam_probs is not None
        self.situation_basis = "observed" if (cam_ok and int(np.argmax(cam_probs)) == top
                                              and cam_probs[top] >= 0.5) else "inferred"

        # 7. alerts
        alerts.extend(self._status_alerts(reports))
        alerts.extend(self._coverage_alerts(reports, top))
        p_fall = float(post[IDX["fallen"]])
        cam_confirms_fall = cam_ok and cam_probs[IDX["fallen"]] >= 0.5
        if not self.fall_active and p_fall >= FALL_ON:
            self.fall_active = True
            self._fall_low = 0
            self.fall_basis = "observed" if cam_confirms_fall else "inferred"
            if self.fall_basis == "observed":
                alerts.append(self._alert("critical", "fall", f"FALL DETECTED - confirmed by camera ({pct(p_fall)}). "
                                          "Caregiver notified.", basis="observed", confidence=round(p_fall, 2)))
            else:
                alerts.append(self._alert("critical", "fall", f"FALL SUSPECTED - inferred without camera ({pct(p_fall)}). "
                                          "Verifying: calling resident, caregiver on standby.", basis="inferred",
                                          confidence=round(p_fall, 2)))
        elif self.fall_active:
            if self.fall_basis == "inferred" and cam_confirms_fall:
                self.fall_basis = "observed"
                alerts.append(self._alert("critical", "fall", "FALL CONFIRMED by camera - escalating to caregiver.",
                                          basis="observed", confidence=round(p_fall, 2)))
            if p_fall < FALL_OFF:
                self._fall_low += 1
                if self._fall_low >= 6:
                    self.fall_active = False
                    alerts.append(self._alert("info", "fall_clear", "Resident is up again - fall alert cleared."))
            else:
                self._fall_low = 0

        if not emit:
            return None
        return self._frame(packets, reports, evidence, alerts, new_reports)

    # ------------------------------------------------------------- alert logic
    def _usable(self, reports: Dict[str, HealthReport]) -> List[str]:
        return [m for m in MODALITIES
                if reports[m].status not in ("OFFLINE", "STUCK") and reports[m].trust >= TRUST_FOR_COVERAGE]

    def _coverage_alerts(self, reports: Dict[str, HealthReport], top: int) -> List[dict]:
        """Losing every sensor is its own safety event: say so loudly instead of quietly coasting on the prior."""
        usable = self._usable(reports)
        if usable:
            self._uncovered = 0
            self._last_covered = (self.t, STATES[top])
            if self.blind:
                self.blind = False
                gap = self.t - self._blind_since
                names = ", ".join(MODALITY_LABELS[m].split(" (")[0] for m in usable)
                return [self._alert("ok", "coverage", f"Sensor coverage restored after {gap:.0f}s ({names}) - "
                                                      "outage-time inferences are being checked.")]
            return []
        self._uncovered += 1
        if not self.blind and self._uncovered >= BLIND_AFTER_TICKS:
            self.blind = True
            self._blind_since = self.t - (BLIND_AFTER_TICKS - 1) * DT
            last = ""
            if self._last_covered:
                lt, ls = self._last_covered
                last = f" Last sensed: {STATE_LABELS[ls].lower()} at t={lt:.0f}s."
            return [self._alert("critical", "coverage",
                                "NO SENSOR COVERAGE - every sensor is offline or untrusted, so Anumaan cannot "
                                f"perceive the resident.{last} Check in now.", basis="unavailable")]
        return []

    def _status_alerts(self, reports: Dict[str, HealthReport]) -> List[dict]:
        out = []
        for m in MODALITIES:
            st = reports[m].status
            cand, n = self._pending_status[m]
            n = n + 1 if st == cand else 1
            self._pending_status[m] = (st, n)
            immediate = st in ("OFFLINE", "STUCK", "RECOVERING")
            if st != self._alerted_status[m] and (immediate or n >= 3):
                prev = self._alerted_status[m]
                self._alerted_status[m] = st
                name = MODALITY_LABELS[m]
                rep = reports[m]
                if st == "OFFLINE":
                    out.append(self._alert("warn", "sensor", f"{name} OFFLINE - switching to cross-modal inference."))
                elif st == "STUCK":
                    out.append(self._alert("warn", "sensor", f"{name} STUCK - frozen readings rejected, "
                                                            "no longer treated as observations."))
                elif st == "DEGRADED":
                    out.append(self._alert("warn", "sensor", f"{name} DEGRADED - noise {rep.noise_ratio:.1f}x normal, "
                                                            f"trust {rep.trust:.0%}."))
                elif st == "INCONSISTENT":
                    out.append(self._alert("warn", "sensor", f"{name} INCONSISTENT - readings contradict the other "
                                                            f"sensors, trust {rep.trust:.0%}."))
                elif st == "RECOVERING":
                    out.append(self._alert("info", "sensor", f"{name} reconnected - on probation while its "
                                                            "readings are verified."))
                elif st == "LIVE" and prev != "LIVE":
                    out.append(self._alert("ok", "sensor", f"{name} verified - full trust restored."))
        return out

    # ------------------------------------------------------------------ output
    def _frame(self, packets, reports, evidence, alerts, new_reports) -> dict:
        post = self.post
        top = int(np.argmax(post))
        ev_by_m = {m: (p, tr) for m, p, tr in evidence}
        ev_list, used = [], []
        sensors = {}
        for m in MODALITIES:
            rep = reports[m]
            pkt = packets.get(m)
            prov = self.provenance[m]
            entry = {
                "status": rep.status, "trust": round(rep.trust, 3), "provenance": prov,
                "noise_ratio": round(rep.noise_ratio, 2), "consistency": round(rep.consistency_z, 2),
                "outage_s": round(rep.outage_s, 1) if rep.status in ("OFFLINE", "STUCK") else 0.0,
                "reasons": rep.reasons,
                "observed": None, "inferred": None,
            }
            if prov in ("observed", "observed_low_trust") and pkt is not None:
                entry["observed"] = {f: round(float(x), 3) for f, x in zip(FEATURES[m], pkt)}
            if self.recon[m] is not None:
                mu, sd = self.recon[m]
                entry["inferred"] = {
                    "mean": {f: round(float(x), 3) for f, x in zip(FEATURES[m], mu)},
                    "sigma": {f: round(float(x), 3) for f, x in zip(FEATURES[m], sd)},
                }
            sensors[m] = entry
            if m in ev_by_m:
                p, tr = ev_by_m[m]
                cues = _cues(m, pkt)
                ev_list.append({"modality": m, "label": MODALITY_LABELS[m], "trust": round(tr, 2),
                                "top": STATES[int(np.argmax(p))], "p": round(float(p.max()), 2), "cues": cues})
                if tr >= TRUST_FOR_EVIDENCE:
                    used.append(f"{', '.join(cues)} ({MODALITY_LABELS[m].split(' (')[0].lower()})")
            else:
                ev_list.append({"modality": m, "label": MODALITY_LABELS[m], "trust": 0.0, "top": None, "p": 0.0,
                                "cues": [rep.status.lower()]})

        state = STATES[top]
        conf = float(post[top])
        if self.situation_basis == "observed":
            expl = f"{STATE_LABELS[state]} ({pct(conf)}) - confirmed by the camera"
            others = [u for u in used if "(camera)" not in u]
            if others:
                expl += "; consistent with " + "; ".join(others)
        else:
            missing = [MODALITY_LABELS[m].split(" (")[0] for m in MODALITIES
                       if self.provenance[m] in ("inferred", "unavailable")]
            lead = f"{STATE_LABELS[state]} ({pct(conf)}) - INFERRED"
            if missing:
                lead += " while " + ", ".join(missing) + (" is" if len(missing) == 1 else " are") + " unavailable"
            if state == "fallen" and self.last_impact and self.t - self.last_impact["t"] < 300:
                li = self.last_impact
                used.insert(0, f"heavy impact {self.t - li['t']:.0f}s ago ({' + '.join(li['sources']) or 'impact sensors'}), "
                               "then stillness")
            if self.blind:
                expl = lead + (f". NO SENSOR COVERAGE for {int(self.t - self._blind_since)}s - this is only the last sensed "
                               "situation projected forward, and confidence fades the longer it lasts")
            else:
                expl = lead + (". Evidence: " + "; ".join(used) if used else ". No trusted evidence - relying on recent history")
        ent = float(-(post * np.log(post)).sum() / np.log(S))

        pos = dict(self.position)
        out_pos = {
            "x_m": round(pos["x"] * ROOM_W_M, 2), "y_m": round(pos["y"] * ROOM_H_M, 2),
            "sx_m": round(pos["sx"] * ROOM_W_M, 2), "sy_m": round(pos["sy"] * ROOM_H_M, 2),
            "provenance": pos["provenance"], "present": round(pos["present"], 3),
        }
        sc = self.scorecard
        return {
            "t": round(self.t, 1),
            "situation": {
                "state": state, "label": STATE_LABELS[state], "confidence": round(conf, 3),
                "uncertainty": round(ent, 3), "basis": self.situation_basis,
                "probs": {s: round(float(p), 4) for s, p in zip(STATES, post)},
                "explanation": expl, "evidence": ev_list,
            },
            "sensors": sensors,
            "position": out_pos,
            "fall_alert": {"active": self.fall_active, "basis": self.fall_basis},
            "coverage": {
                "blind": self.blind,
                "blind_s": round(self.t - self._blind_since, 1) if self.blind else 0.0,
                "usable_sensors": len(self._usable(reports)),
            },
            "alerts": alerts,
            "reports": new_reports,
            "scorecard": {
                "outages_verified": sc["outages_verified"],
                "state_accuracy": round(sc["state_correct"] / sc["outages_verified"], 2) if sc["outages_verified"] else None,
                "mean_position_error_m": round(sc["pos_err_sum"] / sc["pos_n"], 2) if sc["pos_n"] else None,
                "online_scale": {m: round(v, 2) for m, v in self.online_scale.items()},
            },
        }
