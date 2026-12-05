"""Train and calibrate every Anumaan model, then export numpy weights to artifacts/.

    python -m anumaan.train            # ~5-8 minutes on a laptop CPU

Pipeline
  1. simulate labelled episodes (train / validation splits use disjoint seeds)
  2. per-modality situation classifiers (+ two early-fusion baselines for the benchmark:
     one trained on complete data, one trained with whole sensors randomly switched off)
  3. temporal dynamics (transition matrix) and class priors
  4. fusion temperature tau (min validation NLL under random sensor dropout)
  5. cross-modal reconstruction ensembles, trained with modality dropout and memory lags
  6. uncertainty calibration (outage-length aware residuals, 90% interval scaling)
  7. health thresholds (normal roughness, normal cross-modal residual)
"""
from __future__ import annotations

import json
import time
import warnings
from typing import Dict, List

import numpy as np
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier, MLPRegressor
from sklearn.preprocessing import StandardScaler

from .config import DT, MODALITIES, N_FEAT, S, STATES
from .models import N_LAG_BINS, ModelBundle, build_recon_inputs, lag_bin, others
from .nn import FastMLP
from .sim import Episode, random_schedule, simulate_episode

warnings.filterwarnings("ignore", category=ConvergenceWarning)

N_TRAIN, N_VAL, EP_TICKS = 120, 20, 1200
N_ENSEMBLE = 5
SEED_TRAIN, SEED_VAL = 1000, 9000


def log(msg: str):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def fit_classifier(X: np.ndarray, y: np.ndarray, hidden, seed: int) -> FastMLP:
    sc = StandardScaler().fit(X)
    clf = MLPClassifier(hidden_layer_sizes=hidden, alpha=1e-4, max_iter=80, early_stopping=True,
                        n_iter_no_change=6, random_state=seed)
    clf.fit(sc.transform(X), y)
    assert list(clf.classes_) == list(range(S)), "every situation must appear in training data"
    return FastMLP.from_sklearn(sc, clf)


def fit_regressor(X: np.ndarray, Y: np.ndarray, seed: int) -> FastMLP:
    sc = StandardScaler().fit(X)
    reg = MLPRegressor(hidden_layer_sizes=(64, 64), alpha=1e-4, max_iter=60, early_stopping=True,
                       n_iter_no_change=5, random_state=seed)
    reg.fit(sc.transform(X), Y)
    return FastMLP.from_sklearn(sc, reg)


EVENT_MODALITIES = ["audio", "vibration"]
FALLEN = STATES.index("fallen")


def fit_event(X: np.ndarray, onset: np.ndarray) -> dict:
    """Logistic fall-onset detector on one modality's features (calibrated probabilities)."""
    sc = StandardScaler().fit(X)
    lr = LogisticRegression(C=10.0, max_iter=2000)
    lr.fit(sc.transform(X), onset)
    return {"mean": sc.mean_.tolist(), "scale": sc.scale_.tolist(),
            "w": lr.coef_[0].tolist(), "b": float(lr.intercept_[0])}


def event_prob(ev: dict, X: np.ndarray) -> np.ndarray:
    z = ((X - np.array(ev["mean"])) / np.array(ev["scale"])) @ np.array(ev["w"]) + ev["b"]
    return 1.0 / (1.0 + np.exp(-z))


def hazard(E: Dict[str, np.ndarray], w: Dict[str, np.ndarray]) -> np.ndarray:
    """Noisy-OR of trust-weighted onset probabilities -> per-tick fall-transition hazard."""
    keep = None
    for m, pe in E.items():
        term = 1.0 - w[m] * pe
        keep = term if keep is None else keep * term
    return 1.0 - keep


def fuse(P: Dict[str, np.ndarray], w: Dict[str, np.ndarray], A: np.ndarray, pi: np.ndarray,
         tau: float, H: np.ndarray = None) -> np.ndarray:
    """IO-HMM forward pass: event-aware transitions + trust-weighted product-of-experts emissions."""
    T = len(next(iter(P.values())))
    log_pi = np.log(pi)
    L = sum(tau * w[m][:, None] * (np.log(P[m]) - log_pi) for m in P)
    post = pi.copy()
    out = np.zeros((T, S))
    for t in range(T):
        prior = A.T @ post
        if H is not None and H[t] > 0:
            prior = (1.0 - H[t]) * prior
            prior[FALLEN] += H[t]
        lp = np.log(np.maximum(prior, 1e-300)) + L[t]
        post = np.exp(lp - lp.max())
        post /= post.sum()
        post = 0.9995 * post + 0.0005 / S
        out[t] = post
    return out


def window_roughness(X: np.ndarray, win: int = 7) -> np.ndarray:
    d = np.abs(np.diff(X, axis=0)).mean(axis=1)
    return np.median(np.lib.stride_tricks.sliding_window_view(d, win - 1), axis=1)


def recon_dataset(target: str, eps: List[Episode], P_eps: List[Dict[str, np.ndarray]],
                  E_eps: List[Dict[str, np.ndarray]], A, pi, tau, rng: np.random.Generator, stride: int):
    Xs, Ys, bins, navail = [], [], [], []
    for ep, P, E in zip(eps, P_eps, E_eps):
        T = ep.T
        sched = {o: random_schedule(rng, T) for o in others(target)}
        w = {o: sched[o].astype(float) for o in others(target)}
        H = hazard({o: E[o] for o in E if o != target}, w)
        post = fuse({o: P[o] for o in others(target)}, w, A, pi, tau, H)
        idx = np.arange(0, T, stride)
        n = len(idx)
        has_mem = rng.random(n) < 0.75
        lag = np.exp(rng.uniform(0, np.log(900), n)).astype(int) + 1
        src = idx - lag
        has_mem &= src >= 0
        src = np.maximum(src, 0)
        feats = {o: ep.clean[o][idx] for o in others(target)}
        masks = {o: sched[o][idx].astype(float) for o in others(target)}
        mem = ep.clean[target][src]
        age = lag * DT
        X = build_recon_inputs(target, feats, masks, post[idx], mem, has_mem.astype(float), age)
        Xs.append(X)
        Ys.append(ep.clean[target][idx])
        bins.append(np.array([lag_bin(a if h else None) for a, h in zip(age, has_mem)]))
        navail.append(sum(masks[o] for o in masks).astype(int))
    return np.concatenate(Xs), np.concatenate(Ys), np.concatenate(bins), np.concatenate(navail)


def make_splits():
    """The labelled train / validation episodes (deterministic: same seeds every run)."""
    r0 = np.random.default_rng(0)

    def episode(seed: int) -> Episode:
        falls = [int(r0.integers(100, EP_TICKS - 200))] if r0.random() < 0.6 else None
        return simulate_episode(seed, EP_TICKS, forced_falls=falls)

    train = [episode(SEED_TRAIN + i) for i in range(N_TRAIN)]
    val = [episode(SEED_VAL + i) for i in range(N_VAL)]
    return train, val


def dropout_features(feats: Dict[str, np.ndarray], masks: Dict[str, np.ndarray]) -> np.ndarray:
    """Early-fusion input for the dropout baseline: zero-filled features plus one 'is present' flag per sensor."""
    return np.concatenate([np.concatenate([feats[m] * masks[m][:, None], masks[m][:, None].astype(float)], axis=1)
                           for m in MODALITIES], axis=1)


def fit_dropout_baseline(train: List[Episode], val: List[Episode], seed: int = 13):
    """The usual fix for missing sensors: train the fused model with whole sensors randomly switched off
    (modality dropout), and tell it which ones are missing. It has no health monitor, so a frozen or noisy
    sensor still counts as present."""
    rng = np.random.default_rng(seed)
    feats = {m: np.concatenate([e.clean[m] for e in train]) for m in MODALITIES}
    y = np.concatenate([e.y for e in train])
    Xs, ys = [], []
    for rep in range(3):                                  # three different random masks per sample
        p = 0.0 if rep == 0 else 0.4
        masks = {m: rng.random(len(y)) >= p for m in MODALITIES}
        Xs.append(dropout_features(feats, masks)); ys.append(y)
    net = fit_classifier(np.concatenate(Xs), np.concatenate(ys), (64, 64), seed=seed)
    fv = {m: np.concatenate([e.clean[m] for e in val]) for m in MODALITIES}
    yv = np.concatenate([e.y for e in val])
    full = {m: np.ones(len(yv), bool) for m in MODALITIES}
    drop = {m: rng.random(len(yv)) >= 0.4 for m in MODALITIES}
    acc_full = float((net(dropout_features(fv, full)).argmax(1) == yv).mean())
    acc_drop = float((net(dropout_features(fv, drop)).argmax(1) == yv).mean())
    return net, round(acc_full, 4), round(acc_drop, 4)


def main():
    t0 = time.time()
    log(f"simulating {N_TRAIN} train + {N_VAL} validation episodes ({EP_TICKS * DT / 60:.0f} min each)")
    train, val = make_splits()
    y_tr = np.concatenate([e.y for e in train])
    y_va = np.concatenate([e.y for e in val])
    counts = np.bincount(y_tr, minlength=S)
    log("train label counts: " + ", ".join(f"{s}={c}" for s, c in zip(STATES, counts)))

    b = ModelBundle()
    metrics = {}
    rng = np.random.default_rng(7)

    # 2. classifiers -------------------------------------------------------
    for i, m in enumerate(MODALITIES):
        X = np.concatenate([e.clean[m] for e in train])
        aug = np.clip(X + rng.normal(0, 0.05, X.shape), 0, 1)
        sel = rng.random(len(X)) < 0.3
        Xa = np.concatenate([X, aug[sel]])
        ya = np.concatenate([y_tr, y_tr[sel]])
        b.clf[m] = fit_classifier(Xa, ya, (48, 48), seed=i)
        Xv = np.concatenate([e.clean[m] for e in val])
        acc = float((b.clf[m](Xv).argmax(1) == y_va).mean())
        metrics[f"clf_acc_{m}"] = round(acc, 4)
        log(f"classifier[{m}] single-tick validation accuracy = {acc:.3f}")
    Xb = np.concatenate([np.concatenate([e.clean[m] for m in MODALITIES], axis=1) for e in train])
    b.baseline = fit_classifier(Xb, y_tr, (64, 64), seed=11)
    Xbv = np.concatenate([np.concatenate([e.clean[m] for m in MODALITIES], axis=1) for e in val])
    metrics["baseline_early_fusion_acc"] = round(float((b.baseline(Xbv).argmax(1) == y_va).mean()), 4)
    log(f"early-fusion baseline validation accuracy = {metrics['baseline_early_fusion_acc']:.3f}")
    b.baseline_dropout, metrics["baseline_dropout_acc"], metrics["baseline_dropout_acc_random_dropout"] = \
        fit_dropout_baseline(train, val)
    log(f"dropout-trained baseline validation accuracy = {metrics['baseline_dropout_acc']:.3f}")

    # 3. dynamics ----------------------------------------------------------
    C = np.full((S, S), 0.5)
    for e in train:
        np.add.at(C, (e.y[:-1], e.y[1:]), 1.0)
    b.A = C / C.sum(axis=1, keepdims=True)
    b.pi = (counts + 1.0) / (counts + 1.0).sum()

    # fall-onset event detectors (drive event-aware transitions)
    def onsets(e: Episode) -> np.ndarray:
        return np.r_[False, (e.y[1:] == FALLEN) & (e.y[:-1] != FALLEN)]
    on_tr = np.concatenate([onsets(e) for e in train])
    on_va = np.concatenate([onsets(e) for e in val])
    event = {}
    for m in EVENT_MODALITIES:
        event[m] = fit_event(np.concatenate([e.clean[m] for e in train]), on_tr)
        pv = event_prob(event[m], np.concatenate([e.clean[m] for e in val]))
        metrics[f"event_{m}_p_onset"] = round(float(pv[on_va].mean()), 3)
        metrics[f"event_{m}_p_other_p99"] = round(float(np.quantile(pv[~on_va], 0.999)), 3)
        log(f"event[{m}] mean p at fall onsets={pv[on_va].mean():.3f}  p99.9 elsewhere={np.quantile(pv[~on_va], 0.999):.3f}")
    E_tr = [{m: event_prob(event[m], e.clean[m]) for m in EVENT_MODALITIES} for e in train]
    E_va = [{m: event_prob(event[m], e.clean[m]) for m in EVENT_MODALITIES} for e in val]

    P_tr = [{m: np.clip(b.clf[m](e.clean[m]), 1e-4, 1) for m in MODALITIES} for e in train]
    P_va = [{m: np.clip(b.clf[m](e.clean[m]), 1e-4, 1) for m in MODALITIES} for e in val]

    # 4. fusion temperature --------------------------------------------------
    best = None
    for tau in [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.7, 1.0]:
        nll, acc, n = 0.0, 0.0, 0
        r2 = np.random.default_rng(3)
        for e, P, E in zip(val, P_va, E_va):
            w = {m: random_schedule(r2, e.T).astype(float) for m in MODALITIES}
            post = fuse(P, w, b.A, b.pi, tau, hazard(E, w))
            nll += float(-np.log(post[np.arange(e.T), e.y]).sum())
            acc += float((post.argmax(1) == e.y).sum())
            n += e.T
        log(f"tau={tau:.2f}  val NLL/tick={nll / n:.3f}  acc={acc / n:.3f}")
        # maximize accuracy under dropout; NLL breaks ties (low tau over-smooths sudden events)
        if best is None or acc / n > best[2] + 1e-4 or (abs(acc / n - best[2]) <= 1e-4 and nll < best[0]):
            best = (nll, tau, acc / n)
    tau = best[1]
    metrics["fusion_tau"] = tau
    metrics["fusion_acc_random_dropout"] = round(best[2], 4)
    all_on = {m: np.ones(EP_TICKS) for m in MODALITIES}
    acc_full = np.mean([float((fuse(P, all_on, b.A, b.pi, tau, hazard(E, all_on)).argmax(1) == e.y).mean())
                        for e, P, E in zip(val, P_va, E_va)])
    metrics["fusion_acc_all_sensors"] = round(float(acc_full), 4)
    log(f"chosen tau={tau}; fused accuracy all-sensors={acc_full:.3f}, random-dropout={best[2]:.3f}")

    # 5-6. reconstruction ensembles + uncertainty calibration ------------------
    alea_sigma, recon_scale, recon_metrics = {}, {}, {}
    for m in MODALITIES:
        X, Y, _, _ = recon_dataset(m, train, P_tr, E_tr, b.A, b.pi, tau, rng, stride=2)
        nets = []
        for k in range(N_ENSEMBLE):
            boot = rng.integers(0, len(X), len(X))
            nets.append(fit_regressor(X[boot], Y[boot], seed=100 + k))
        b.recon[m] = nets
        Xv, Yv, bins, nav = recon_dataset(m, val, P_va, E_va, b.A, b.pi, tau, rng, stride=2)
        preds = np.stack([net(Xv) for net in nets])
        mu = np.clip(preds.mean(0), 0, 1)
        ens_var = preds.var(0)
        res2 = (Yv - mu) ** 2
        n_f = N_FEAT[m]
        glob = np.sqrt(np.maximum(res2.mean(0) - ens_var.mean(0), 1e-4))
        table = np.zeros((N_LAG_BINS, len(MODALITIES), n_f))
        for lb in range(N_LAG_BINS):
            sel_l = bins == lb
            row = np.sqrt(np.maximum(res2[sel_l].mean(0) - ens_var[sel_l].mean(0), 1e-4)) if sel_l.sum() > 50 else glob
            for na in range(len(MODALITIES)):
                sel = sel_l & (nav == na)
                if sel.sum() > 50:
                    table[lb, na] = np.sqrt(np.maximum(res2[sel].mean(0) - ens_var[sel].mean(0), 1e-4))
                else:
                    table[lb, na] = row
        table = np.maximum(table, 0.01)
        sig = np.sqrt(ens_var + table[bins, nav] ** 2)
        c = float(np.quantile(np.abs(Yv - mu) / sig, 0.9) / 1.645)
        alea_sigma[m] = table.tolist()
        recon_scale[m] = c
        cover = float((np.abs(Yv - mu) <= 1.645 * c * sig).mean())
        mae = float(np.abs(Yv - mu).mean())
        recon_metrics[m] = {"mae": round(mae, 4), "coverage90": round(cover, 3), "scale": round(c, 3)}
        log(f"reconstruction[{m}] MAE={mae:.3f}  90%-interval coverage={cover:.3f}  scale={c:.2f}")
    metrics["reconstruction"] = recon_metrics
    b.meta = {"tau": tau, "alea_sigma": alea_sigma, "recon_scale": recon_scale, "event": event}

    # 7. health thresholds (on clean validation streams, all sensors available) -
    rough_thr, z_thr = {}, {}
    for m in MODALITIES:
        r = np.concatenate([window_roughness(e.clean[m]) for e in val])
        rough_thr[m] = float(np.quantile(r, 0.995) * 1.15)
        zs = []
        for e, P, E in zip(val[:8], P_va[:8], E_va[:8]):
            post = fuse(P, all_on, b.A, b.pi, tau, hazard(E, all_on))
            prior = np.vstack([b.pi, post[:-1]]) @ b.A
            ema, out = None, []
            for t in range(0, e.T):
                mu, sd = b.reconstruct(m, {o: e.clean[o][t] for o in others(m)}, prior[t], None, None)
                z = float(np.sqrt(np.mean(((e.clean[m][t] - mu) / sd) ** 2)))
                ema = z if ema is None else 0.85 * ema + 0.15 * z
                out.append(ema)
            zs.extend(out[10:])
        z_thr[m] = float(np.quantile(zs, 0.995) * 1.1)
        log(f"health[{m}] roughness threshold={rough_thr[m]:.4f}  consistency z threshold={z_thr[m]:.2f}")
    b.meta.update({
        "rough_thr": rough_thr, "z_thr": z_thr,
        "metrics": metrics,
        "training": {"train_episodes": N_TRAIN, "val_episodes": N_VAL, "episode_ticks": EP_TICKS,
                     "dt_s": DT, "train_hours": round(N_TRAIN * EP_TICKS * DT / 3600, 2),
                     "ensemble_size": N_ENSEMBLE, "seconds": round(time.time() - t0, 1)},
        "states": STATES,
    })
    b.save()
    log(f"saved artifacts in {time.time() - t0:.0f}s")
    print(json.dumps(metrics, indent=2))


def baseline_only():
    """Add the dropout-trained baseline to existing artifacts without retraining (or changing) anything else."""
    t0 = time.time()
    b = ModelBundle.load()
    log("simulating the same train / validation episodes")
    train, val = make_splits()
    b.baseline_dropout, acc_full, acc_drop = fit_dropout_baseline(train, val)
    b.meta.setdefault("metrics", {}).update({"baseline_dropout_acc": acc_full,
                                              "baseline_dropout_acc_random_dropout": acc_drop})
    b.save()
    log(f"dropout baseline: accuracy all sensors={acc_full:.3f}, random dropout={acc_drop:.3f} ({time.time() - t0:.0f}s)")


if __name__ == "__main__":
    import sys
    baseline_only() if "--baseline-only" in sys.argv else main()
