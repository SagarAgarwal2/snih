"""How much does each sensor matter? Measured, not guessed.

    python -m anumaan.sensor_value      # writes artifacts/sensor_value.json

Runs the full Anumaan engine on held-out episodes (each with one fall) for every combination of
sensors being offline (all 16 of them). The episodes are simulated once and then masked, so every
combination sees exactly the same resident, the same day and the same fall: the only difference
is which sensors are missing.

The table drives the "Fix this sensor first" advice in the dashboard: for the sensors that are
broken right now, which single repair would catch the most falls?
"""
from __future__ import annotations

import itertools
import json
import time
from typing import Dict, Iterable, List, Optional

import numpy as np

from .config import IDX, MODALITIES
from .engine import AnumaanEngine
from .models import ARTIFACT_DIR, ModelBundle, model_sha
from .sim import Episode, simulate_episode

T_EP = 600           # 300 s per episode
N_EP = 20            # episodes (one fall each)
OUT_FROM = 60        # sensors are offline from 30 s in, after the engine has settled
SEED0 = 70_000       # held out: training and the main benchmark use other seeds
FALL_WINDOW = 20     # an alarm within 10 s of the fall counts as caught (same rule as the benchmark)

REASONS = {
    "camera": "It sees where she is and what she is doing.",
    "audio": "It hears falls, voices and the TV.",
    "vibration": "It feels footsteps and impacts, even in the dark.",
    "ambient": "It notices movement and cooking from the air and temperature.",
}


def combo_key(broken: Iterable[str]) -> str:
    b = sorted(set(broken), key=MODALITIES.index)
    return "+".join(b) if b else "none"


def _mask(ep: Episode, broken) -> Dict[str, np.ndarray]:
    avail = {m: ep.avail[m].copy() for m in MODALITIES}
    for m in broken:
        avail[m][OUT_FROM:] = False
    return avail


def _run(b: ModelBundle, ep: Episode, avail) -> tuple:
    eng = AnumaanEngine(b)
    T = ep.T
    pred = np.zeros(T, dtype=np.int64)
    alarm = np.zeros(T, bool)
    for t in range(T):
        packets = {m: (ep.obs[m][t] if avail[m][t] else None) for m in MODALITIES}
        eng.step(packets, emit=False)
        pred[t] = int(np.argmax(eng.post))
        alarm[t] = eng.post[IDX["fallen"]] >= 0.6
    caught = sum(1 for f in ep.falls if alarm[f:f + FALL_WINDOW].any())
    acc = float((pred[OUT_FROM:] == ep.y[OUT_FROM:]).mean())
    return caught, len(ep.falls), acc


def main():
    t0 = time.time()
    b = ModelBundle.load()
    rng = np.random.default_rng(321)
    eps = []
    for i in range(N_EP):
        fall = int(rng.integers(200, T_EP - 120))
        eps.append(simulate_episode(SEED0 + i, T_EP, forced_falls=[fall]))
    combos = {}
    for r in range(len(MODALITIES) + 1):
        for broken in itertools.combinations(MODALITIES, r):
            caught = falls = 0
            accs = []
            for ep in eps:
                c, f, a = _run(b, ep, _mask(ep, broken))
                caught += c
                falls += f
                accs.append(a)
            key = combo_key(broken)
            combos[key] = {"broken": list(broken), "falls_caught": caught, "falls": falls,
                           "accuracy": round(float(np.mean(accs)), 3)}
            print(f"[{time.time() - t0:5.0f}s] broken={key:32s} falls {caught}/{falls}  "
                  f"accuracy {combos[key]['accuracy']:.3f}", flush=True)
    out = {
        "model_sha": model_sha(),
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "method": (f"{N_EP} held-out episodes of {T_EP // 2} s, one fall each; the listed sensors are offline "
                   f"from {OUT_FROM // 2} s on. Same episodes for every combination. A fall counts as caught "
                   f"if the fall alert fires within {FALL_WINDOW // 2} s. Accuracy is over the outage period."),
        "episodes": N_EP,
        "combos": combos,
        "reasons": REASONS,
        "runtime_s": round(time.time() - t0, 1),
    }
    path = ARTIFACT_DIR / "sensor_value.json"
    path.write_text(json.dumps(out, indent=2))
    print(f"wrote {path} in {time.time() - t0:.0f}s")


# --------------------------------------------------------------------------- advice
def load_table(path=None) -> Optional[dict]:
    p = path or (ARTIFACT_DIR / "sensor_value.json")
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def fix_first(table: Optional[dict], broken: List[str]) -> Optional[dict]:
    """Rank the broken sensors by how many falls a repair of just that one would catch."""
    if not table or not broken:
        return None
    combos = table["combos"]
    now = combos.get(combo_key(broken))
    if now is None:
        return None
    ranked = []
    for m in broken:
        after = combos[combo_key([x for x in broken if x != m])]
        ranked.append({
            "modality": m,
            "falls_after": after["falls_caught"],
            "gain": after["falls_caught"] - now["falls_caught"],
            "accuracy_after": after["accuracy"],
            "reason": table["reasons"].get(m, ""),
        })
    ranked.sort(key=lambda r: (-r["falls_after"], -r["accuracy_after"], MODALITIES.index(r["modality"])))
    return {"falls": now["falls"], "falls_now": now["falls_caught"], "accuracy_now": now["accuracy"],
            "ranked": ranked}


if __name__ == "__main__":
    main()
