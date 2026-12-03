"""Per-sensor health & trust estimation.

Four independent signals:
  1. availability  - did a packet arrive this tick?
  2. liveness      - are readings bit-identical (frozen frame / stuck ADC)?
  3. noise         - is the tick-to-tick roughness far above the calibrated normal?
  4. consistency   - can the *other trusted* sensors explain this reading?
                     (residual z-score against cross-modal reconstruction; catches drift)
A returning sensor serves a probation period before it regains full trust.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

STUCK_REPEATS = 3      # identical consecutive packets => frozen (real sensors always jitter)
PROBATION_TICKS = 10   # 5 s of verification after a sensor comes back
Z_ALPHA = 0.15
Z_CLIP = 2.5


@dataclass
class HealthReport:
    status: str           # LIVE | DEGRADED | INCONSISTENT | RECOVERING | STUCK | OFFLINE
    trust: float          # 0..1 weight used by the fusion engine
    fresh: bool           # a new, non-frozen packet arrived this tick
    noise_ratio: float
    consistency_z: float
    returned: bool = False  # True on the first good tick after an outage
    outage_s: float = 0.0   # length of the outage that just ended / is ongoing
    reasons: list = field(default_factory=list)


class SensorHealth:
    def __init__(self, modality: str, rough_thr: float, z_thr: float, dt: float):
        self.m = modality
        self.rough_thr = rough_thr
        self.z_thr = z_thr
        self.dt = dt
        self.window: deque = deque(maxlen=7)
        self.rough_ema: Optional[float] = None
        self.z_ema = z_thr * 0.5
        self.probation = 0
        self.down = False
        self.down_ticks = 0
        self.status = "LIVE"
        self.trust = 1.0

    def _reset_after_outage(self):
        self.window.clear()
        self.rough_ema = None
        self.z_ema = self.z_thr * 0.5
        self.probation = PROBATION_TICKS

    def update(self, packet: Optional[np.ndarray], z: Optional[float]) -> HealthReport:
        reasons = []
        # 1. availability
        if packet is None:
            self.down = True
            self.down_ticks += 1
            self.status, self.trust = "OFFLINE", 0.0
            return HealthReport("OFFLINE", 0.0, False, 0.0, 0.0, outage_s=self.down_ticks * self.dt,
                                reasons=["no packets received"])

        # 2. liveness (frozen readings)
        frozen = False
        if self.window and np.array_equal(packet, self.window[-1]):
            repeats = 1
            for prev in reversed(self.window):
                if np.array_equal(prev, packet):
                    repeats += 1
                else:
                    break
            frozen = repeats >= STUCK_REPEATS
        if frozen:
            self.window.append(packet.copy())
            self.down = True
            self.down_ticks += 1
            self.status, self.trust = "STUCK", 0.0
            return HealthReport("STUCK", 0.0, False, 0.0, 0.0, outage_s=self.down_ticks * self.dt,
                                reasons=["identical readings - frozen sensor"])

        returned, outage_s = False, 0.0
        if self.down:
            returned, outage_s = True, self.down_ticks * self.dt
            self.down, self.down_ticks = False, 0
            self._reset_after_outage()
        self.window.append(packet.copy())

        # 3. noise / roughness (median over the window: one genuine spike is not "noise")
        if len(self.window) >= 3:
            arr = np.stack(self.window)
            rough = float(np.median(np.abs(np.diff(arr, axis=0)).mean(axis=1)))
            self.rough_ema = rough if self.rough_ema is None else 0.7 * self.rough_ema + 0.3 * rough
        ratio = (self.rough_ema or 0.0) / self.rough_thr
        r_noise = 1.0 if ratio <= 1.0 else float(np.exp(-1.5 * (ratio - 1.0)))
        noisy = r_noise < (0.85 if self.status == "DEGRADED" else 0.6)  # hysteresis: no flapping
        if noisy:
            reasons.append(f"noise {ratio:.1f}x normal")

        # 4. cross-modal consistency
        if z is not None:
            # clip: a single surprising reading (a real impact) must not crash trust;
            # only *sustained* disagreement (drift, miscalibration) does.
            self.z_ema = (1 - Z_ALPHA) * self.z_ema + Z_ALPHA * min(z, Z_CLIP * self.z_thr)
        r_cons = 1.0 if self.z_ema <= self.z_thr else float(np.exp(-0.7 * (self.z_ema - self.z_thr)))
        inconsistent = r_cons < (0.85 if self.status == "INCONSISTENT" else 0.6)
        if inconsistent:
            reasons.append("disagrees with other sensors")

        ramp = 1.0
        if self.probation > 0:
            ramp = 0.3 + 0.7 * (PROBATION_TICKS - self.probation) / PROBATION_TICKS
            self.probation -= 1
            reasons.append("probation after reconnect")

        trust = float(np.clip(r_noise * r_cons * ramp, 0.0, 1.0))
        if ramp < 1.0:
            status = "RECOVERING"
        elif noisy:
            status = "DEGRADED"
        elif inconsistent:
            status = "INCONSISTENT"
        else:
            status = "LIVE"
        self.status, self.trust = status, trust
        return HealthReport(status, trust, True, ratio, self.z_ema / max(self.z_thr, 1e-6),
                            returned=returned, outage_s=outage_s, reasons=reasons)
