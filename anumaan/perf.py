"""Measure inference speed, model size and memory.

    python -m anumaan.perf             # writes artifacts/perf.json

Timing covers the engine only (health, fusion, reconstruction, provenance, alerts),
not the simulator, over a held-out episode with cascading sensor failures so the
expensive reconstruction paths are exercised.
"""
from __future__ import annotations

import json
import platform
import resource
import sys
import time

import numpy as np

from . import __version__
from .benchmark import SCENARIOS
from .config import DT, MODALITIES
from .engine import AnumaanEngine
from .models import ARTIFACT_DIR, ModelBundle, model_sha
from .sim import simulate_episode

TICKS = 2000


def timed_run(bundle: ModelBundle, ep, emit: bool) -> np.ndarray:
    eng = AnumaanEngine(bundle)
    out = np.zeros(ep.T)
    for t in range(ep.T):
        packets = {m: (ep.obs[m][t] if ep.avail[m][t] else None) for m in MODALITIES}
        t0 = time.perf_counter()
        eng.step(packets, emit=emit)
        out[t] = time.perf_counter() - t0
    return out * 1000.0  # ms


def main():
    t_load = time.perf_counter()
    bundle = ModelBundle.load()
    load_ms = (time.perf_counter() - t_load) * 1000
    store = np.load(ARTIFACT_DIR / "models.npz")
    n_params = int(sum(store[k].size for k in store.files if "/W" in k or "/b" in k))
    size_mb = (ARTIFACT_DIR / "models.npz").stat().st_size / 1e6

    # cascading failures, stretched over 2000 ticks
    faults = [(int(a * 2), int(b * 2), m, mode) for a, b, m, mode in SCENARIOS["chaos"][1]]
    ep = simulate_episode(77_777, TICKS, faults=faults, forced_falls=[900])
    timed_run(bundle, ep, emit=True)  # warm-up
    # best of 3 runs per mode (standard practice: filters out OS scheduling noise)
    core = min((timed_run(bundle, ep, emit=False) for _ in range(3)), key=lambda a: a.mean())
    full = min((timed_run(bundle, ep, emit=True) for _ in range(3)), key=lambda a: a.mean())

    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    rss_mb = rss / 1e6 if sys.platform == "darwin" else rss / 1e3

    def stats(a):
        return {"mean": round(float(a.mean()), 3), "p50": round(float(np.percentile(a, 50)), 3),
                "p95": round(float(np.percentile(a, 95)), 3), "p99": round(float(np.percentile(a, 99)), 3)}

    homes_per_core = int((DT * 1000) / full.mean())
    out = {
        "model_sha": model_sha(),
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "version": __version__,
        "hardware": {"machine": platform.machine(), "platform": platform.platform(terse=True),
                     "python": platform.python_version(), "numpy": np.__version__},
        "ticks_measured": TICKS,
        "tick_interval_ms": DT * 1000,
        "engine_step_ms": stats(core),
        "engine_step_with_dashboard_frame_ms": stats(full),
        "realtime_headroom_x": round((DT * 1000) / full.mean(), 0),
        "homes_per_cpu_core_realtime": homes_per_core,
        "model_parameters": n_params,
        "model_file_mb": round(size_mb, 2),
        "model_load_ms": round(load_ms, 1),
        "process_peak_rss_mb": round(rss_mb, 1),
        "runtime_dependencies": ["numpy"],
        "notes": "Single thread. Timing excludes the simulator. homes_per_cpu_core assumes one engine "
                 "per home updating every 0.5 s and ignores network/serialisation overhead. "
                 "Peak RSS is the whole Python process (interpreter + numpy + simulator).",
    }
    (ARTIFACT_DIR / "perf.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
