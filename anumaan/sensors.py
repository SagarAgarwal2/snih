"""Sensor models (edge feature extractors) and fault injection.

Each sensor turns the true world state into a small, noisy feature vector in [0, 1],
the kind of output a real edge device would emit (a person detector's box and pose,
audio event probabilities, geophone energy, ambient readings).
"""
from __future__ import annotations

from typing import Dict, Optional

import numpy as np

from .config import FEATURES, MODALITIES
from .world import WorldState

POSTURE_ONEHOT = {
    "standing": np.array([1.0, 0.0, 0.0]),
    "sitting": np.array([0.0, 1.0, 0.0]),
    "lying": np.array([0.0, 0.0, 1.0]),
}


class SensorSuite:
    """Clean (fault-free) readings for all modalities. Holds per-sensor edge state."""

    def __init__(self, rng: np.random.Generator):
        self.rng = rng
        self._vib_loc = np.array([0.5, 0.5])
        self._vib_age = 120.0

    def read(self, w: WorldState) -> Dict[str, np.ndarray]:
        return {
            "camera": self._camera(w),
            "audio": self._audio(w),
            "vibration": self._vibration(w),
            "ambient": self._ambient(w),
        }

    # ---------------------------------------------------------------- camera
    def _camera(self, w: WorldState) -> np.ndarray:
        n = self.rng.normal
        if w.present:
            presence = 0.93 + n(0, 0.03)
            x, y = w.x + n(0, 0.012), w.y + n(0, 0.012)
            post = POSTURE_ONEHOT[w.posture] * 0.85 + 0.05 + n(0, 0.04, 3)
            motion = min(w.speed / 0.07, 1.0) * 0.8 + n(0, 0.04)
        else:
            presence = 0.04 + n(0, 0.03)
            x, y = 0.5 + n(0, 0.1), 0.5 + n(0, 0.1)
            post = 0.33 + n(0, 0.05, 3)
            motion = 0.02 + n(0, 0.02)
        v = np.concatenate([[presence, x, y], post, [motion]])
        return np.clip(v, 0.0, 1.0)

    # ----------------------------------------------------------------- audio
    def _audio(self, w: WorldState) -> np.ndarray:
        n = self.rng.normal
        a = w.activity
        level = 32.0 + {"walking": 10, "cooking": 22, "sitting": 3}.get(a, 0)
        speech = 0.05
        if w.talking:
            level += 15
            speech = 0.85
        if w.tv:
            level += 18
            speech = max(speech, 0.8)
        impact = 0.03
        if w.impact == "fall":
            level += 35
            impact = 0.92
        elif w.impact == "drop":
            level += 30
            impact = 0.85
        appliance = 0.85 if a == "cooking" else 0.05
        footsteps = 0.75 if a == "walking" else (0.2 if a == "cooking" else 0.05)
        v = np.array([
            (level + n(0, 2.0)) / 90.0,
            speech + n(0, 0.05),
            impact + n(0, 0.04),
            appliance + n(0, 0.05),
            footsteps + n(0, 0.05),
        ])
        return np.clip(v, 0.0, 1.0)

    # ------------------------------------------------------------- vibration
    def _vibration(self, w: WorldState) -> np.ndarray:
        n = self.rng.normal
        a = w.activity
        energy = {"walking": 0.5, "cooking": 0.18, "sitting": 0.06, "resting": 0.02,
                  "fallen": 0.03, "empty": 0.01}[a]
        cadence = 0.6 if a == "walking" else 0.03
        impact = 0.02
        if w.impact == "fall":
            energy, impact = 1.0, 0.9
        elif w.impact == "drop":
            energy, impact = max(energy, 0.4), 0.3
        # The geophone array localizes footsteps / impacts; it remembers the last fix.
        if energy > 0.12:
            self._vib_loc = np.array([w.x + n(0, 0.06), w.y + n(0, 0.06)])
            self._vib_age = 0.0
        else:
            self._vib_age += 0.5
        v = np.array([
            energy + n(0, 0.03),
            cadence + n(0, 0.04),
            impact + n(0, 0.03),
            self._vib_loc[0] + n(0, 0.005),
            self._vib_loc[1] + n(0, 0.005),
            min(self._vib_age / 120.0, 1.0) + n(0, 0.005),
        ])
        return np.clip(v, 0.0, 1.0)

    # --------------------------------------------------------------- ambient
    def _ambient(self, w: WorldState) -> np.ndarray:
        n = self.rng.normal
        p_motion = {"walking": 0.95, "cooking": 0.7, "sitting": 0.25, "resting": 0.05,
                    "fallen": 0.05, "empty": 0.0}[w.activity]
        motion = 1.0 if self.rng.random() < p_motion else 0.0
        v = np.array([
            motion * 0.9 + 0.05 + n(0, 0.02),
            (w.co2 - 400.0) / 800.0 + n(0, 0.01),
            (w.temp - 18.0) / 15.0 + n(0, 0.006),
        ])
        return np.clip(v, 0.0, 1.0)


FAULT_MODES = ("ok", "offline", "frozen", "noisy", "drift", "dark")


class FaultyChannel:
    """Wraps one modality's clean stream and applies an injected fault."""

    def __init__(self, modality: str, rng: np.random.Generator):
        self.modality = modality
        self.rng = rng
        self.mode = "ok"
        self._held: Optional[np.ndarray] = None
        self._ticks = 0

    def set_mode(self, mode: str):
        if mode != self.mode:
            self.mode = mode
            self._held = None
            self._ticks = 0

    def apply(self, clean: np.ndarray) -> Optional[np.ndarray]:
        self._ticks += 1
        m = self.mode
        if m == "ok":
            return clean
        if m == "offline":
            return None
        if m == "frozen":
            if self._held is None:
                self._held = clean.copy()
            return self._held.copy()
        if m == "noisy":
            return np.clip(clean + self.rng.normal(0, 0.22, clean.shape), 0, 1)
        if m == "drift":
            bias = min(0.004 * self._ticks, 0.5)
            return np.clip(clean + bias, 0, 1)
        if m == "dark":
            v = clean.copy()
            if self.modality == "camera":
                v[0] = v[0] * 0.35 + self.rng.normal(0, 0.12)
                v[1:3] += self.rng.normal(0, 0.18, 2)
                v[3:6] += self.rng.normal(0, 0.25, 3)
                v[6] += self.rng.normal(0, 0.2)
            else:
                v += self.rng.normal(0, 0.22, v.shape)
            return np.clip(v, 0, 1)
        raise ValueError(f"unknown fault mode {m}")


class SensorNetwork:
    """Clean sensors + one fault channel per modality -> packets (array or None)."""

    def __init__(self, rng: np.random.Generator):
        self.suite = SensorSuite(rng)
        self.channels = {m: FaultyChannel(m, rng) for m in MODALITIES}

    def set_fault(self, modality: str, mode: str):
        self.channels[modality].set_mode(mode)

    def faults(self) -> Dict[str, str]:
        return {m: c.mode for m, c in self.channels.items()}

    def read(self, w: WorldState):
        clean = self.suite.read(w)
        packets = {m: self.channels[m].apply(clean[m]) for m in MODALITIES}
        return clean, packets


def feature_dict(modality: str, v: Optional[np.ndarray]):
    if v is None:
        return None
    return {f: round(float(x), 4) for f, x in zip(FEATURES[modality], v)}
