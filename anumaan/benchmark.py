"""Benchmark Anumaan against conventional approaches under injected sensor failures.

    python -m anumaan.benchmark        # writes artifacts/benchmark.json

Methods
  standard_zero_fill   early-fusion classifier (all features concatenated) + HMM smoothing;
                       missing sensors are zero-filled. The usual "train on full data" model.
  last_value_hold      same model, but a missing sensor's last packet is replayed (stale data
                       silently presented as current).
  dropout_trained      early-fusion classifier trained with whole sensors randomly switched off and told
                       which are missing (modality dropout) + HMM smoothing. The usual modern fix; it has
                       no health monitor, so a frozen or noisy sensor still counts as present.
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
from .models import ARTIFACT_DIR, ModelBundle, model_sha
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
METHODS = ["standard_zero_fill", "last_value_hold", "dropout_trained", "camera_only", "anumaan_no_health", "anumaan"]
METHOD_LABELS = {
    "standard_zero_fill": "Standard ML (zero-fill)",
    "last_value_hold": "Last-value hold",
    "dropout_trained": "Trained with missing sensors",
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
    # trained with modality dropout, told which sensors are missing
    from .train import dropout_features
    Pd = hmm(b.baseline_dropout(dropout_features(ep.obs, ep.avail)), np.ones(T, bool), b.A, b.pi)
    # camera only
    cam_ok = ep.avail["camera"]
    Pc = hmm(b.clf["camera"](ep.obs["camera"]), cam_ok, b.A, b.pi)

    cam_pos = ep.obs["camera"][:, 1:3]
    for name, P in (("standard_zero_fill", Pz), ("last_value_hold", Pl), ("dropout_trained", Pd), ("camera_only", Pc)):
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


N_BINS = 10


def episode_stats(ep: Episode, o: dict) -> dict:
    """Additive per-episode totals; metrics (and bootstrap resamples) are built by summing these."""
    P, valid = o["P"], o["valid"]
    pred = np.where(valid, P.argmax(1), -1)
    conf = P.max(1)[valid]
    correct = (pred == ep.y)[valid].astype(float)
    st = {"n": ep.T, "n_correct": int((pred == ep.y).sum())}
    # confusion counts, last column = "no answer" (system unavailable)
    cm = np.zeros((S, S + 1), dtype=np.int64)
    np.add.at(cm, (ep.y, np.where(pred < 0, S, pred)), 1)
    st["cm"] = cm
    # calibration bins (same edges as before: (lo, hi])
    b = np.clip(np.ceil(conf * N_BINS).astype(int) - 1, 0, N_BINS - 1)
    st["bin_n"] = np.bincount(b, minlength=N_BINS)
    st["bin_conf"] = np.bincount(b, weights=conf, minlength=N_BINS)
    st["bin_correct"] = np.bincount(b, weights=correct, minlength=N_BINS)
    # falls
    alarm = valid & (P[:, IDX["fallen"]] >= 0.6)
    st["falls"], st["detected"], st["latency"] = 0, 0, []
    for f in ep.falls:
        st["falls"] += 1
        hit = np.where(alarm[f:f + 20])[0]
        if len(hit):
            st["detected"] += 1
            st["latency"].append(hit[0] * 0.5)
    rising = np.where(alarm & ~np.concatenate([[False], alarm[:-1]]))[0]
    is_fallen = ep.y == IDX["fallen"]
    st["false_alarms"] = sum(1 for r in rising if not is_fallen[max(0, r - 4):min(ep.T, r + 5)].any())
    st["hours"] = ep.T * 0.5 / 3600
    # position
    present = ep.y != IDX["empty"]
    cam_out = ep.mode["camera"] != "ok"
    has = present & ~np.isnan(o["pos"][:, 0])
    err = np.hypot((o["pos"][:, 0] - ep.pos[:, 0]) * ROOM_W_M, (o["pos"][:, 1] - ep.pos[:, 1]) * ROOM_H_M)
    st["pos_err"] = (float(err[has].sum()), int(has.sum()))
    st["pos_err_outage"] = (float(err[has & cam_out].sum()), int((has & cam_out).sum()))
    st["pos_cov"] = (int(has.sum()), int(present.sum()))
    st["pos_cov_outage"] = (int((has & cam_out).sum()), int((present & cam_out).sum()))
    st["cover"] = (0, 0)
    if o.get("sigma") is not None:
        inf = o["inferred_pos"] & present
        zx = np.abs(o["pos"][:, 0] - ep.pos[:, 0]) / np.maximum(o["sigma"][:, 0], 1e-6)
        zy = np.abs(o["pos"][:, 1] - ep.pos[:, 1]) / np.maximum(o["sigma"][:, 1], 1e-6)
        st["cover"] = (int(((zx <= 1.645) & inf).sum() + ((zy <= 1.645) & inf).sum()), int(2 * inf.sum()))
    # observations presented while the sensor was offline/frozen
    fo_num = fo_den = 0
    for m in MODALITIES:
        faulty = np.isin(ep.mode[m], FAULTY_FOR_FALSE_OBS)
        fo_den += int(faulty.sum())
        fo_num += int((faulty & o["observed"][m]).sum())
    st["false_obs"] = (fo_num, fo_den)
    return st


def _pair_sum(stats: List[dict], key: str):
    return sum(s[key][0] for s in stats), sum(s[key][1] for s in stats)


def metrics_from_stats(stats: List[dict]) -> dict:
    n = sum(s["n"] for s in stats)
    cm = sum(s["cm"] for s in stats)
    f1s = []
    for c in range(S):
        tp = cm[c, c]
        fp = cm[:, c].sum() - tp
        fn = cm[c, :].sum() - tp
        if tp + fn > 0:
            f1s.append(2 * tp / max(2 * tp + fp + fn, 1))
    bin_n = sum(s["bin_n"] for s in stats)
    bin_conf = sum(s["bin_conf"] for s in stats)
    bin_correct = sum(s["bin_correct"] for s in stats)
    n_valid = bin_n.sum()
    ece = 0.0
    if n_valid:
        nz = bin_n > 0
        ece = float(np.sum(bin_n[nz] / n_valid * np.abs(bin_conf[nz] / bin_n[nz] - bin_correct[nz] / bin_n[nz])))
    falls = sum(s["falls"] for s in stats)
    detected = sum(s["detected"] for s in stats)
    latency = [x for s in stats for x in s["latency"]]
    hours = sum(s["hours"] for s in stats)
    pe, pn = _pair_sum(stats, "pos_err")
    po, pon = _pair_sum(stats, "pos_err_outage")
    ca, cb = _pair_sum(stats, "pos_cov")
    oa, ob = _pair_sum(stats, "pos_cov_outage")
    ch, cn = _pair_sum(stats, "cover")
    fo_num, fo_den = _pair_sum(stats, "false_obs")
    return {
        "accuracy": round(float(sum(s["n_correct"] for s in stats) / n), 4),
        "macro_f1": round(float(np.mean(f1s)), 4),
        "fall_recall": round(detected / falls, 4) if falls else None,
        "fall_latency_s": round(float(np.mean(latency)), 2) if latency else None,
        "fall_latency_max_s": round(float(np.max(latency)), 2) if latency else None,
        "false_alarms_per_hour": round(sum(s["false_alarms"] for s in stats) / hours, 2),
        "ece": round(float(ece), 4),
        "position_error_m": round(pe / pn, 3) if pn else None,
        "position_coverage": round(ca / max(cb, 1), 4),
        "position_error_outage_m": round(po / pon, 3) if pon else None,
        "position_coverage_outage": round(oa / max(ob, 1), 4),
        "false_observation_rate": round(fo_num / fo_den, 4) if fo_den else None,
        "interval90_coverage": round(ch / cn, 4) if cn else None,
    }


def metrics_for(eps: List[Episode], outs: List[dict]) -> dict:
    return metrics_from_stats([episode_stats(ep, o) for ep, o in zip(eps, outs)])


def bootstrap_headline(stats, metric_keys, methods=METHODS, n_boot=2000, seed=7):
    """95% intervals for the scenario-averaged headline metrics, resampling episodes within each scenario."""
    rng = np.random.default_rng(seed)
    out = {}
    for name, (metric, keys) in metric_keys.items():
        out[name] = {}
        for mth in methods:
            draws = []
            for _ in range(n_boot):
                vals = []
                for k in keys:
                    st = stats[k][mth]
                    idx = rng.integers(0, len(st), len(st))
                    v = metrics_from_stats([st[i] for i in idx])[metric]
                    if v is not None:
                        vals.append(v)
                if vals:
                    draws.append(np.mean(vals))
            out[name][mth] = ([round(float(np.percentile(draws, 2.5)), 4), round(float(np.percentile(draws, 97.5)), 4)]
                              if draws else None)
    return out


def main():
    t0 = time.time()
    b = ModelBundle.load()
    rng = np.random.default_rng(123)
    results, info, stats = {}, {}, {}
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
        stats[key] = {mth: [episode_stats(ep, o) for ep, o in zip(eps, outs[mth])] for mth in METHODS}
        results[key] = {mth: metrics_from_stats(stats[key][mth]) for mth in METHODS}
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
    cam_keys = ["camera_offline", "camera_audio_offline", "camera_dark", "camera_frozen", "chaos"]
    t_b = time.time()
    headline_ci = bootstrap_headline(stats, {
        "accuracy_under_faults": ("accuracy", fault_keys),
        "fall_recall_under_faults": ("fall_recall", fault_keys),
        "false_alarms_per_hour_under_faults": ("false_alarms_per_hour", fault_keys),
        "false_observation_rate": ("false_observation_rate", fault_keys),
        "ece_under_faults": ("ece", fault_keys),
    })
    headline_ci["interval90_coverage"] = bootstrap_headline(
        stats, {"x": ("interval90_coverage", cam_keys)}, methods=["anumaan"])["x"]["anumaan"]
    print(f"bootstrap intervals in {time.time() - t_b:.0f}s", flush=True)
    all_lat = [x for k in fault_keys for st in stats[k]["anumaan"] for x in st["latency"]]
    fall_latency = {"mean_s": round(float(np.mean(all_lat)), 2), "max_s": round(float(np.max(all_lat)), 2),
                    "share_same_tick": round(float(np.mean(np.array(all_lat) == 0)), 4), "n": len(all_lat),
                    "tick_s": 0.5}
    from scipy.stats import beta  # training/benchmark environment only
    fall_counts = {}
    for mth in METHODS:
        d = sum(st["detected"] for k in fault_keys for st in stats[k][mth])
        n = sum(st["falls"] for k in fault_keys for st in stats[k][mth])
        lo = float(beta.ppf(0.025, d, n - d + 1)) if d > 0 else 0.0
        hi = float(beta.ppf(0.975, d + 1, n - d)) if d < n else 1.0
        fall_counts[mth] = {"detected": d, "falls": n, "exact_ci95": [round(lo, 4), round(hi, 4)]}
    out = {
        "model_sha": model_sha(),
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "config": {"episodes_per_scenario": N_EP, "episode_s": T_EP * 0.5, "fault_window_s": [W0 * 0.5, W1 * 0.5],
                   "falls_per_episode": 1, "seeds": "held-out (never used in training)"},
        "methods": METHODS, "method_labels": METHOD_LABELS,
        "scenarios": info, "results": results, "headline": headline,
        "headline_ci95": headline_ci, "fall_latency_anumaan": fall_latency, "fall_counts_under_faults": fall_counts,
        "ci_method": "percentile bootstrap, 2000 resamples of episodes within each scenario",
        "seconds": round(time.time() - t0, 1),
    }
    ARTIFACT_DIR.mkdir(exist_ok=True)
    (ARTIFACT_DIR / "benchmark.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(headline, indent=2))


if __name__ == "__main__":
    main()
