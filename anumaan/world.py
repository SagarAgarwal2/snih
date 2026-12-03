"""Latent world simulator: one resident in a studio flat.

The world holds the *ground truth* (activity, position, physical room state).
Sensors observe it imperfectly; the engine never reads it directly.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import numpy as np

from .config import DT, ZONE_ACTIVITY, ZONES

WALK_SPEED = 0.07  # normalized units per tick (~0.85 m/s)

DWELL_S = {
    "sitting": (40, 200),
    "cooking": (40, 160),
    "resting": (60, 300),
    "empty": (30, 150),
    "fallen": (30, 120),
}

POSTURE = {
    "empty": "none",
    "walking": "standing",
    "cooking": "standing",
    "sitting": "sitting",
    "resting": "lying",
    "fallen": "lying",
}


@dataclass
class WorldState:
    t: float
    activity: str
    x: float
    y: float
    posture: str
    speed: float
    impact: Optional[str]  # None | "fall" | "drop"
    tv: bool
    talking: bool
    co2: float
    temp: float

    @property
    def present(self) -> bool:
        return self.activity != "empty"


class World:
    """Semi-Markov activity model with continuous motion and room physics."""

    def __init__(self, rng: np.random.Generator, autonomous: bool = True,
                 fall_rate: float = 1 / 1800, drop_rate: float = 1 / 400,
                 auto_recover: bool = True, start: str = "sitting"):
        self.rng = rng
        self.autonomous = autonomous
        self.fall_rate = fall_rate
        self.drop_rate = drop_rate
        self.auto_recover = auto_recover
        self.t = 0.0
        self.activity = start
        zone = {"sitting": "sofa", "resting": "bed", "cooking": "kitchen", "empty": "door"}.get(start, "table")
        self.x, self.y = ZONES[zone]
        self.target: Optional[Tuple[float, float]] = None
        self.target_zone: Optional[str] = None
        self.timer = self._dwell(start) if start in DWELL_S else 0.0
        self.tv = False
        self.talking = False
        self.co2 = 650.0
        self.temp = 22.0
        self.speed = 0.0
        self._pending_impact: Optional[str] = None
        self._anchor = (self.x, self.y)

    # ------------------------------------------------------------------ helpers
    def _dwell(self, activity: str) -> float:
        lo, hi = DWELL_S[activity]
        return float(self.rng.uniform(lo, hi))

    def _walk_to(self, zone: Optional[str] = None, point: Optional[Tuple[float, float]] = None):
        if self.activity == "empty":
            self.x, self.y = ZONES["door"]
        self.activity = "walking"
        if zone is not None:
            self.target_zone = zone
            self.target = ZONES[zone]
        else:
            self.target_zone = None
            self.target = point if point is not None else (
                float(self.rng.uniform(0.3, 0.75)), float(self.rng.uniform(0.3, 0.7)))

    def _pick_next(self):
        r = self.rng.random()
        if r < 0.22:
            self._walk_to("kitchen")
        elif r < 0.44:
            self._walk_to("sofa")
        elif r < 0.60:
            self._walk_to("bed")
        elif r < 0.70:
            self._walk_to("door")
        else:
            self._walk_to(None)

    # ----------------------------------------------------------------- commands
    def command(self, name: str, **kw):
        """Scripted / interactive control used by the demo and benchmark."""
        if name == "go_to":
            if self.activity == "fallen":
                return
            zone = kw.get("zone")
            if zone == "point":
                self._walk_to(None, kw.get("point"))
            else:
                self._walk_to(zone)
        elif name == "fall":
            if self.activity not in ("empty", "fallen"):
                self.activity = "fallen"
                self.target = None
                self._pending_impact = "fall"
                self.timer = self._dwell("fallen")
                self.talking = False
        elif name == "get_up":
            if self.activity == "fallen":
                self._walk_to("sofa")
        elif name == "drop":
            if self.activity in ("walking", "cooking"):
                self._pending_impact = "drop"
        elif name == "tv":
            self.tv = bool(kw.get("on", not self.tv))
        elif name == "leave":
            if self.activity != "fallen":
                self._walk_to("door")
        elif name == "enter":
            if self.activity == "empty":
                self._walk_to(None, (0.7, 0.65))

    # --------------------------------------------------------------------- step
    def step(self) -> WorldState:
        self.t += DT
        impact = self._pending_impact
        self._pending_impact = None
        px, py = self.x, self.y

        if self.activity == "walking":
            tx, ty = self.target if self.target else (self.x, self.y)
            dx, dy = tx - self.x, ty - self.y
            d = float(np.hypot(dx, dy))
            if d < WALK_SPEED * 0.8:
                self.x, self.y = tx, ty
                if self.target_zone in ZONE_ACTIVITY:
                    self.activity = ZONE_ACTIVITY[self.target_zone]
                    self.timer = self._dwell(self.activity)
                    self._anchor = (self.x, self.y)
                elif self.autonomous:
                    self._pick_next()
                else:
                    self._walk_to(None)
            else:
                step = WALK_SPEED * (0.9 + 0.2 * self.rng.random())
                self.x += dx / d * step + self.rng.normal(0, 0.004)
                self.y += dy / d * step + self.rng.normal(0, 0.004)
                if self.autonomous and self.rng.random() < self.fall_rate:
                    self.command("fall")
                    impact = "fall"
                    self._pending_impact = None
        elif self.activity in ("sitting", "cooking", "resting"):
            ax, ay = self._anchor
            wob = 0.03 if self.activity == "cooking" else 0.006
            self.x = ax + float(np.clip(self.rng.normal(0, wob), -0.06, 0.06))
            self.y = ay + float(np.clip(self.rng.normal(0, wob * 0.6), -0.04, 0.04))
            if self.activity == "cooking" and self.autonomous and self.rng.random() < self.drop_rate:
                impact = "drop"
            if self.autonomous:
                self.timer -= DT
                if self.timer <= 0:
                    self._pick_next()
        elif self.activity == "empty":
            self.x, self.y = ZONES["door"]
            if self.autonomous:
                self.timer -= DT
                if self.timer <= 0:
                    self._walk_to(None, (0.7, 0.65))
        elif self.activity == "fallen":
            if self.autonomous and self.auto_recover:
                self.timer -= DT
                if self.timer <= 0:
                    self._walk_to("sofa")

        self.x = float(np.clip(self.x, 0.03, 0.97))
        self.y = float(np.clip(self.y, 0.03, 0.97))
        self.speed = float(np.hypot(self.x - px, self.y - py)) if self.activity == "walking" else 0.0

        # Conversation / phone calls (only while awake and settled).
        if self.activity in ("sitting", "cooking"):
            if not self.talking and self.rng.random() < 0.015:
                self.talking = True
            elif self.talking and self.rng.random() < 0.08:
                self.talking = False
        else:
            self.talking = False

        # TV is a confounder: speech-like audio even when nobody is talking (or home).
        if self.autonomous:
            if not self.tv and self.activity == "sitting" and self.rng.random() < 0.01:
                self.tv = True
            elif self.tv and self.rng.random() < 0.004:
                self.tv = False

        # Room physics: CO2 from breathing, heat from the stove.
        occupied = self.activity != "empty"
        self.co2 += (1.2 if occupied else 0.0) + (0.4 if self.activity == "cooking" else 0.0)
        self.co2 -= 0.003 * (self.co2 - 420.0)
        self.temp += 0.02 if self.activity == "cooking" else 0.0
        self.temp -= 0.004 * (self.temp - 22.0)

        return WorldState(
            t=self.t, activity=self.activity, x=self.x, y=self.y,
            posture=POSTURE[self.activity], speed=self.speed, impact=impact,
            tv=self.tv, talking=self.talking, co2=self.co2, temp=self.temp,
        )
