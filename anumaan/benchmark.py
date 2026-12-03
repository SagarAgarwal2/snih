"""Benchmark Anumaan against conventional approaches under injected sensor failures.

    python -m anumaan.benchmark        # writes artifacts/benchmark.json

Methods
  standard_zero_fill   early-fusion classifier (all features concatenated) + HMM smoothing;
                       missing sensors are zero-filled. The usual "train on full data" model.
  last_value_hold      same model, but a missing sensor's last packet is replayed (stale data
                       silently presented as current).
  camera_only          camera classifier + HMM; reports "unavailable" when the camera is down.
  anumaan_no_health    Anumaan fusion with availability-only weights (ablation: no health monitor).
  anumaan              full system.

Every scenario uses held-out seeds and forces one fall inside the fault window.
"""
from __future__ import annotations

import json
import time
from typing import Dict, List

import numpy as np

from .config import IDX, MODALITIES, ROOM_H_M, ROOM_W_M, S
from .engine import AnumaanEngine
from .models import ARTIFACT_DIR, ModelBundle
from .sim import Episode, simulate_episode

T_EP = 1000          # 500 s per episode
N_EP = 14            # episodes per scenario
W0, W1 = 200, 800    # fault window (ticks)
SEED0 = 50_000

SCENARIOS = {
    "all_ok": ("All sensors healthy", []),
    "camera_offline": ("Camera offline (5 min)", [(W0, W1, "camera", "offline")]),
    "camera_audio_offline": ("Camera + microphone offline", [(W0, W1, "camera", "offline"), (W0, W1, "audio", "offline")]),
    "camera_dark": ("Camera degraded (lights off)", [(W0, W1, "camera", "dark")]),
    "camera_frozen": ("Camera frozen frame", [(W0, W1, "camera", "frozen")]),
    "audio_drift": ("Microphone drifting", [(W0, W1, "audio", "drift")]),
    "vibration_noisy": ("Vibration sensor noisy", [(W0, W1, "vibration", "noisy")]),
    "chaos": ("Cascading failures", [(150, 450, "camera", "offline"), (300, 650, "audio", "noisy"),
                                     (500, 850, "vibration", "frozen"), (600, 900, "camera", "dark")]),
}
METHODS = ["standard_zero_fill", "last_value_hold", "camera_only", "anumaan_no_health", "anumaan"]
METHOD_LABELS = {
    "standard_zero_fill": "Standard ML (zero-fill)",
    "last_value_hold": "Last-value hold",
    "camera_only": "Camera-only system",
    "anumaan_no_health": "Anumaan w/o health monitor",
    "anumaan": "Anumaan (full)",
}
FAULTY_FOR_FALSE_OBS = ("offline", "frozen")


def hmm(P: np.ndarray, valid: np.ndarray, A: np.ndarray, pi: np.ndarray) -> np.ndarray:
    log_pi = np.log(pi)
    post = pi.copy()
    out = np.zeros_like(P)
    for t in range(len(P)):
        lp = np.log(np.maximum(A.T @ post, 1e-300))
        if valid[t]:
            lp = lp + np.log(np.clip(P[t], 1e-4, 1)) - log_pi
        post = np.exp(lp - lp.max())
        post /= post.sum()
        post = 0.9995 * post + 0.0005 / S
        out[t] = post
    return out


def run_baselines(b: ModelBundle, ep: Episode) -> Dict[str, dict]:
    T = ep.T
    res = {}
    # zero-fill
    Xz = np.concatenate([ep.obs[m] * ep.avail[m][:, None] for m in MODALITIES], axis=1)
    Pz = hmm(b.baseline(Xz), np.ones(T, bool), b.A, b.pi)
    # last value hold
    held = {}
    for m in MODALITIES:
        h = ep.obs[m].copy()
        last = np.zeros(h.shape[1])
        for t in range(T):
            if ep.avail[m][t]:
                last = h[t]
            else:
                h[t] = last
        held[m] = h
    Xl = np.concatenate([held[m] for m in MODALITIES], axis=1)
    Pl = hmm(b.baseline(Xl), np.ones(T, bool), b.A, b.pi)
    # camera only
    cam_ok = ep.avail["camera"]
    Pc = hmm(b.clf["camera"](ep.obs["camera"]), cam_ok, b.A, b.pi)

    cam_pos = ep.obs["camera"][:, 1:3]
    for name, P in (("standard_zero_fill", Pz), ("last_value_hold", Pl), ("camera_only", Pc)):
        out = {"P": P, "valid": np.ones(T, bool), "pos": np.full((T, 2), np.nan), "sigma": None,
               "observed": {m: np.zeros(T, bool) for m in MODALITIES}}
        if name == "camera_only":
            out["valid"] = cam_ok.copy()
        if name == "last_value_hold":
            out["pos"] = held["camera"][:, 1:3]
            for m in MODALITIES:
                out["observed"][m][:] = True          # replayed data is presented as current
        else:
            out["pos"][cam_ok] = cam_pos[cam_ok]
            for m in MODALITIES:
                out["observed"][m] = ep.avail[m].copy()  # whatever arrives is trusted as an observation
        res[name] = out
    return res


def run_engine(b: ModelBundle, ep: Episode, use_health: bool) -> dict:
    eng = AnumaanEngine(b, use_health=use_health)
    T = ep.T
    P = np.zeros((T, S))
    pos = np.zeros((T, 2))
    sig = np.zeros((T, 2))
    inferred_pos = np.zeros(T, bool)
    observed = {m: np.zeros(T, bool) for m in MODALITIES}
    for t in range(T):
        packets = {m: (ep.obs[m][t] if ep.avail[m][t] else None) for m in MODALITIES}
        eng.step(packets, emit=False)
        P[t] = eng.post
        p = eng.position
        pos[t] = (p["x"], p["y"])
        sig[t] = (p["sx"], p["sy"])
        inferred_pos[t] = p["provenance"] == "inferred"
        for m in MODALITIES:
            observed[m][t] = eng.provenance[m] in ("observed", "observed_low_trust")
    return {"P": P, "valid": np.ones(T, bool), "pos": pos, "sigma": sig, "inferred_pos": inferred_pos,
            "observed": observed}


def metrics_for(eps: List[Episode], outs: List[dict]) -> dict:
    y_all, pred_all, conf_all, correct_all = [], [], [], []
    falls, detected, latency = 0, 0, []
    false_alarms, hours = 0, 0.0
    pos_err, pos_err_outage, pos_cov, pos_cov_outage = [], [], [], []
    fo_num, fo_den = 0, 0
    cover_hits, cover_n = 0, 0
    for ep, o in zip(eps, outs):
        P, valid = o["P"], o["valid"]
        pred = np.where(valid, P.argmax(1), -1)
        conf = P.max(1)
        y_all.append(ep.y)
        pred_all.append(pred)
        conf_all.append(conf[valid])
        correct_all.append((pred == ep.y)[valid])
        # falls
        alarm = valid & (P[:, IDX["fallen"]] >= 0.6)
        for f in ep.falls:
            falls += 1
            hit = np.where(alarm[f:f + 20])[0]
            if len(hit):
                detected += 1
                latency.append(hit[0] * 0.5)
        rising = np.where(alarm & ~np.concatenate([[False], alarm[:-1]]))[0]
        is_fallen = ep.y == IDX["fallen"]
        for r in rising:
            lo, hi = max(0, r - 4), min(ep.T, r + 5)
            if not is_fallen[lo:hi].any():
                false_alarms += 1
        hours += ep.T * 0.5 / 3600
        # position
        present = ep.y != IDX["empty"]
        cam_out = ep.mode["camera"] != "ok"
        has = present & ~np.isnan(o["pos"][:, 0])
        err = np.hypot((o["pos"][:, 0] - ep.pos[:, 0]) * ROOM_W_M, (o["pos"][:, 1] - ep.pos[:, 1]) * ROOM_H_M)
        pos_err.extend(err[has])
        pos_err_outage.extend(err[has & cam_out])
        pos_cov.append((has.sum(), present.sum()))
        pos_cov_outage.append(((has & cam_out).sum(), (present & cam_out).sum()))
        if o.get("sigma") is not None:
            inf = o["inferred_pos"] & present
            zx = np.abs(o["pos"][:, 0] - ep.pos[:, 0]) / np.maximum(o["sigma"][:, 0], 1e-6)
            zy = np.abs(o["pos"][:, 1] - ep.pos[:, 1]) / np.maximum(o["sigma"][:, 1], 1e-6)
            cover_hits += int(((zx <= 1.645) & inf).sum() + ((zy <= 1.645) & inf).sum())
            cover_n += int(2 * inf.sum())
        # false observations
        for m in MODALITIES:
            faulty = np.isin(ep.mode[m], FAULTY_FOR_FALSE_OBS)
            fo_den += int(faulty.sum())
            fo_num += int((faulty & o["observed"][m]).sum())

    y = np.concatenate(y_all)
    pred = np.concatenate(pred_all)
    conf = np.concatenate(conf_all)
    correct = np.concatenate(correct_all)
    f1s = []
    for s in range(S):
        tp = np.sum((pred == s) & (y == s))
        fp = np.sum((pred == s) & (y != s))
        fn = np.sum((pred != s) & (y == s))
        if tp + fn > 0:
            f1s.append(2 * tp / max(2 * tp + fp + fn, 1))
    ece = 0.0
    if len(conf):
        bins = np.linspace(0, 1, 11)
        for lo, hi in zip(bins[:-1], bins[1:]):
            sel = (conf > lo) & (conf <= hi)
            if sel.any():
                ece += sel.mean() * abs(conf[sel].mean() - correct[sel].mean())
    cov = sum(a for a, _ in pos_cov) / max(sum(b for _, b in pos_cov), 1)
    cov_o = sum(a for a, _ in pos_cov_outage) / max(sum(b for _, b in pos_cov_outage), 1)
    return {
        "accuracy": round(float((pred == y).mean()), 4),
        "macro_f1": round(float(np.mean(f1s)), 4),
        "fall_recall": round(detected / falls, 4) if falls else None,
        "fall_latency_s": round(float(np.mean(latency)), 2) if latency else None,
        "false_alarms_per_hour": round(false_alarms / hours, 2),
        "ece": round(float(ece), 4),
        "position_error_m": round(float(np.mean(pos_err)), 3) if pos_err else None,
        "position_coverage": round(float(cov), 4),
        "position_error_outage_m": round(float(np.mean(pos_err_outage)), 3) if pos_err_outage else None,
        "position_coverage_outage": round(float(cov_o), 4),
        "false_observation_rate": round(fo_num / fo_den, 4) if fo_den else None,
        "interval90_coverage": round(cover_hits / cover_n, 4) if cover_n else None,
    }


def main():
    t0 = time.time()
    b = ModelBundle.load()
    rng = np.random.default_rng(123)
    results, info = {}, {}
    for si, (key, (label, faults)) in enumerate(SCENARIOS.items()):
        eps = []
        for i in range(N_EP):
            fall = int(rng.integers(W0 + 100, W1 - 100))
            eps.append(simulate_episode(SEED0 + si * 1000 + i, T_EP, faults=faults, forced_falls=[fall]))
        outs = {mth: [] for mth in METHODS}
        for ep in eps:
            base = run_baselines(b, ep)
            for k, v in base.items():
                outs[k].append(v)
            outs["anumaan_no_health"].append(run_engine(b, ep, use_health=False))
            outs["anumaan"].append(run_engine(b, ep, use_health=True))
        results[key] = {mth: metrics_for(eps, outs[mth]) for mth in METHODS}
        info[key] = {"label": label, "faults": [list(f) for f in faults]}
        a = results[key]
        print(f"[{time.time() - t0:5.0f}s] {label:32s} acc: " +
              "  ".join(f"{mth}={a[mth]['accuracy']:.3f}" for mth in METHODS) +
              f" | fall recall anumaan={a['anumaan']['fall_recall']} zero-fill={a['standard_zero_fill']['fall_recall']}",
              flush=True)

    fault_keys = [k for k in SCENARIOS if k != "all_ok"]

    def avg(method, metric, keys=fault_keys):
        vals = [results[k][method][metric] for k in keys if results[k][method][metric] is not None]
        return round(float(np.mean(vals)), 4) if vals else None

    headline = {
        "accuracy_under_faults": {m: avg(m, "accuracy") for m in METHODS},
        "fall_recall_under_faults": {m: avg(m, "fall_recall") for m in METHODS},
        "false_alarms_per_hour_under_faults": {m: avg(m, "false_alarms_per_hour") for m in METHODS},
        "false_observation_rate": {m: avg(m, "false_observation_rate") for m in METHODS},
        "ece_under_faults": {m: avg(m, "ece") for m in METHODS},
        "position_coverage_outage": {m: avg(m, "position_coverage_outage",
                                            ["camera_offline", "camera_audio_offline", "chaos"]) for m in METHODS},
        "interval90_coverage": avg("anumaan", "interval90_coverage",
                                   ["camera_offline", "camera_audio_offline", "camera_dark", "camera_frozen", "chaos"]),
    }
    out = {
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "config": {"episodes_per_scenario": N_EP, "episode_s": T_EP * 0.5, "fault_window_s": [W0 * 0.5, W1 * 0.5],
                   "falls_per_episode": 1, "seeds": "held-out (never used in training)"},
        "methods": METHODS, "method_labels": METHOD_LABELS,
        "scenarios": info, "results": results, "headline": headline,
        "seconds": round(time.time() - t0, 1),
    }
    ARTIFACT_DIR.mkdir(exist_ok=True)
    (ARTIFACT_DIR / "benchmark.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(headline, indent=2))


if __name__ == "__main__":
    main()
