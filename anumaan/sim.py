"""Episode generation for training and benchmarking (ground truth + clean + faulty streams)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from .config import IDX, MODALITIES, N_FEAT
from .sensors import SensorNetwork
from .world import World

Fault = Tuple[int, int, str, str]  # (start_tick, end_tick, modality, mode)


@dataclass
class Episode:
    y: np.ndarray                      # (T,) true situation index
    pos: np.ndarray                    # (T, 2) true position (normalized)
    clean: Dict[str, np.ndarray]       # (T, n_m) fault-free readings
    obs: Dict[str, np.ndarray]         # (T, n_m) delivered readings (zeros where missing)
    avail: Dict[str, np.ndarray]       # (T,) packet delivered?
    mode: Dict[str, np.ndarray]        # (T,) injected fault mode per tick (str)
    falls: List[int]                   # ticks where a fall started

    @property
    def T(self) -> int:
        return len(self.y)


def simulate_episode(seed: int, n_ticks: int, faults: Sequence[Fault] = (),
                     forced_falls: Optional[Sequence[int]] = None,
                     start: Optional[str] = None) -> Episode:
    rng = np.random.default_rng(seed)
    if start is None:
        start = str(rng.choice(["sitting", "resting", "cooking", "empty", "sitting"]))
    world = World(rng, autonomous=True, fall_rate=0.0 if forced_falls is not None else 1 / 1500,
                  auto_recover=True, start=start)
    net = SensorNetwork(rng)
    forced = set(forced_falls or [])
    prep = {f - 14 for f in forced}

    y = np.zeros(n_ticks, dtype=np.int64)
    pos = np.zeros((n_ticks, 2))
    clean = {m: np.zeros((n_ticks, N_FEAT[m])) for m in MODALITIES}
    obs = {m: np.zeros((n_ticks, N_FEAT[m])) for m in MODALITIES}
    avail = {m: np.zeros(n_ticks, dtype=bool) for m in MODALITIES}
    mode = {m: np.empty(n_ticks, dtype=object) for m in MODALITIES}
    falls: List[int] = []
    prev = None
    for t in range(n_ticks):
        for m in MODALITIES:
            want = "ok"
            for a, b, fm, fmode in faults:
                if fm == m and a <= t < b:
                    want = fmode
            net.set_fault(m, want)
        if t in prep:
            if world.activity == "empty":
                world.command("enter")
            elif world.activity != "fallen":
                world.command("go_to", zone="point")
        if t in forced:
            world.command("fall")
        w = world.step()
        c, p = net.read(w)
        y[t] = IDX[w.activity]
        pos[t] = (w.x, w.y)
        if w.activity == "fallen" and prev != "fallen":
            falls.append(t)
        prev = w.activity
        for m in MODALITIES:
            clean[m][t] = c[m]
            mode[m][t] = net.channels[m].mode
            if p[m] is not None:
                obs[m][t] = p[m]
                avail[m][t] = True
    return Episode(y, pos, clean, obs, avail, mode, falls)


def random_schedule(rng: np.random.Generator, T: int, on_mean: float = 300, off_mean: float = 150,
                    p_always_on: float = 0.25) -> np.ndarray:
    """Alternating available / unavailable segments (training-time modality dropout)."""
    out = np.ones(T, dtype=bool)
    if rng.random() < p_always_on:
        return out
    t, on = 0, rng.random() < 0.6
    while t < T:
        d = int(rng.exponential(on_mean if on else off_mean)) + 1
        out[t:t + d] = on
        t += d
        on = not on
    return out
