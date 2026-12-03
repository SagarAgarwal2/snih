"""A live demo session: world + sensor network + engine + scripted guided demo."""
from __future__ import annotations

from typing import List, Optional

import numpy as np

from .config import MODALITIES, ROOM_H_M, ROOM_W_M, STATE_LABELS
from .engine import AnumaanEngine
from .models import ModelBundle
from .sensors import SensorNetwork
from .world import World

# (time_s, actions, caption). Actions: ("cmd", name, kwargs) | ("fault", modality, mode) | ("end",)
GUIDED_SCRIPT = [
    (0, [("cmd", "go_to", {"zone": "kitchen"})],
     "All four sensors are live. Anumaan fuses camera, microphone, floor vibration and ambient sensors."),
    (12, [],
     "Cooking. The situation is OBSERVED: the camera confirms what the other sensors suggest."),
    (20, [("fault", "camera", "dark")],
     "Lights off. The camera image turns to noise, so its trust score falls and fusion leans on the other sensors."),
    (30, [("fault", "camera", "offline")],
     "Camera lost. Instead of 'sensor unavailable', Anumaan reconstructs it: an INFERRED ghost with a growing uncertainty halo."),
    (42, [("cmd", "go_to", {"zone": "point", "point": (0.5, 0.5)})],
     "The resident leaves the kitchen. Footstep vibrations and sound keep the inferred track alive."),
    (50, [("cmd", "fall", {})],
     "A fall. The microphone hears an impact, the floor feels a heavy hit, then stillness."),
    (53, [],
     "The alert is honest: FALL SUSPECTED (INFERRED). It asks for verification instead of claiming it saw the fall."),
    (64, [("fault", "camera", "ok")],
     "Camera restored. It serves a probation period while Anumaan grades its own inferences against reality."),
    (73, [],
     "Fall CONFIRMED by camera. The recalibration report shows how accurate the inference was and tunes future uncertainty."),
    (82, [("cmd", "get_up", {}), ("fault", "audio", "noisy")],
     "The resident gets up. Now the microphone picks up interference: noise is detected and its vote is down-weighted."),
    (96, [("fault", "vibration", "frozen")],
     "The vibration sensor freezes. Identical readings are physically implausible, so they are rejected, not shown as live data."),
    (110, [("fault", "audio", "ok"), ("fault", "vibration", "ok")],
     "Sensors restored and re-verified. At no point was an inference presented as an observation."),
    (124, [("end",)],
     "Guided demo complete. Now break the sensors yourself, or trigger events from the panel."),
]


class Session:
    def __init__(self, bundle: ModelBundle, seed: Optional[int] = None, mode: str = "free"):
        self.bundle = bundle
        self.seed = seed
        self.start(mode)

    def start(self, mode: str):
        self.mode = mode
        self.rng = np.random.default_rng(self.seed)
        guided = mode == "guided"
        self.world = World(self.rng, autonomous=not guided, fall_rate=0.0, auto_recover=False,
                           start="sitting")
        self.net = SensorNetwork(self.rng)
        self.engine = AnumaanEngine(self.bundle)
        self.script = list(GUIDED_SCRIPT) if guided else []
        self.caption = None if guided else "Free mode: the resident lives their day. Break sensors or trigger events."
        self.done_script = not guided
        self.frames = 0

    # ---------------------------------------------------------------- commands
    def command(self, msg: dict):
        kind = msg.get("type")
        if kind == "fault":
            m, mode = msg.get("modality"), msg.get("mode", "ok")
            if m in MODALITIES:
                self.net.set_fault(m, mode)
        elif kind == "event":
            name = msg.get("name")
            if name == "tv_on":
                self.world.command("tv", on=True)
            elif name == "tv_off":
                self.world.command("tv", on=False)
            elif name == "go_to":
                self.world.command("go_to", zone=msg.get("zone"))
            elif name in ("fall", "get_up", "drop", "leave", "enter"):
                self.world.command(name)
        elif kind == "guided":
            self.start("guided")
        elif kind in ("free", "reset"):
            self.start("free")

    def _run_script(self):
        t = self.world.t
        while self.script and self.script[0][0] <= t + 1e-9:
            _, actions, caption = self.script.pop(0)
            if caption:
                self.caption = caption
            for a in actions:
                if a[0] == "cmd":
                    self.world.command(a[1], **a[2])
                elif a[0] == "fault":
                    self.net.set_fault(a[1], a[2])
                elif a[0] == "end":
                    self.done_script = True
                    self.mode = "free"
                    self.world.autonomous = True

    # -------------------------------------------------------------------- step
    def step(self) -> dict:
        if not self.done_script:
            self._run_script()
        w = self.world.step()
        _, packets = self.net.read(w)
        frame = self.engine.step(packets)
        self.frames += 1
        frame["truth"] = {"state": w.activity, "label": STATE_LABELS[w.activity],
                          "x_m": round(w.x * ROOM_W_M, 2), "y_m": round(w.y * ROOM_H_M, 2),
                          "tv": w.tv, "impact": w.impact}
        frame["faults"] = self.net.faults()
        frame["mode"] = self.mode
        frame["caption"] = self.caption
        if self.mode == "guided" and not self.done_script:
            frame["progress"] = round(min(w.t / GUIDED_SCRIPT[-1][0], 1.0), 3)
        return frame


def guided_events() -> List[dict]:
    return [{"t": t, "caption": c} for t, _, c in GUIDED_SCRIPT]
