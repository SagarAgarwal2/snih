"""A live demo session: world + sensor network + engine + scripted guided demo."""
from __future__ import annotations

from typing import List, Optional

import numpy as np

from .config import IDX, MODALITIES, ROOM_H_M, ROOM_W_M, S, STATE_LABELS, STATES
from .engine import AnumaanEngine
from .models import ModelBundle
from .sensors import SensorNetwork
from .world import World

# (time_s, actions, caption). Actions:
#   ("cmd", name, kwargs) | ("fault", modality, mode) | ("end",)
#   ("chapter", number, title)        starts a chapter of the story
#   ("focus", [panels])               panels to highlight while playing
#   ("hold", talking_point, [panels]) stop the clock until the presenter continues; dim the rest
# Panel keys match data-spot attributes in the dashboard.
GUIDED_SCRIPT = [
    (0, [("chapter", 1, "A normal morning"), ("cmd", "go_to", {"zone": "kitchen"}), ("focus", ["sensors"])],
     "Mum is at home. All four sensors are working: camera, microphone, floor sensor and air sensor."),
    (12, [("focus", ["situation", "compare"])],
     "She's cooking. Everything is marked SEEN, because the camera confirms what the other sensors suggest."),
    (20, [("chapter", 2, "The camera goes dark"), ("fault", "camera", "dark"), ("focus", ["sensors"])],
     "The lights go off. The camera now sees only noise, so Anumaan stops trusting it and listens to the other sensors."),
    (30, [("fault", "camera", "offline"), ("focus", ["room", "compare"])],
     "Now the camera is off completely. A typical camera system loses her. Anumaan keeps estimating where she is: the dashed circle."),
    (34, [("hold", "Camera off. The typical system says 'status unknown'. Anumaan is still tracking her, "
                   "from footsteps and sound, and marks it ESTIMATED.", ["room", "compare"])], None),
    (42, [("chapter", 3, "A fall, with no camera"), ("cmd", "go_to", {"zone": "point", "point": (0.5, 0.5)}),
          ("focus", ["room"])],
     "She walks out of the kitchen. Footsteps on the floor sensor keep the estimate moving."),
    (50, [("cmd", "fall", {}), ("focus", ["sensors"])],
     "She falls. The microphone hears the thud, the floor feels the impact, then everything goes still."),
    (53, [("focus", ["compare", "phone"])],
     "Anumaan raises an honest alert: FALL SUSPECTED, estimated. It asks someone to check, instead of claiming it saw the fall."),
    (55, [("hold", "Fall caught with the camera off. The typical system raised no alert at all. "
                   "The family's phone says 'possible fall, we're checking'.", ["compare", "phone"])], None),
    (64, [("chapter", 4, "Was I right?"), ("fault", "camera", "ok"), ("focus", ["recal"])],
     "The camera comes back. Anumaan doesn't trust it straight away: first it checks its own guesses against what the camera sees."),
    (73, [("focus", ["recal", "phone", "compare"])],
     "Fall CONFIRMED on camera. Anumaan grades itself: was its guess right, and how far off was its position estimate?"),
    (76, [("hold", "It guessed right in the dark, and now it knows by how much. "
                   "That result tunes how confident it should be next time.", ["recal", "phone"])], None),
    (82, [("chapter", 5, "Broken, but still sending"), ("cmd", "get_up", {}), ("fault", "audio", "noisy"),
          ("focus", ["sensors"])],
     "Mum gets up. Now the microphone starts crackling with interference. Anumaan notices and gives it less say."),
    (96, [("fault", "vibration", "frozen"), ("focus", ["sensors"])],
     "The floor sensor freezes and repeats the same reading. Real sensors never do that, so Anumaan ignores it instead of showing it as live."),
    (101, [("hold", "Broken sensors that keep sending data are the dangerous ones. "
                    "Anumaan spots them and stops trusting them; a normal system would believe them.", ["sensors"])], None),
    (110, [("fault", "audio", "ok"), ("fault", "vibration", "ok"), ("focus", ["sensors", "situation"])],
     "Everything is back and re-checked. At no point did Anumaan pass off a guess as something it saw."),
    (122, [("end",)],
     "Guided demo complete. Now break the sensors yourself in Free mode."),
]
CHAPTERS = [(t, a[1], a[2]) for t, acts, _ in GUIDED_SCRIPT for a in acts if a[0] == "chapter"]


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
        self.chapter = None
        self.focus: List[str] = []
        self.story_end = False
        self.hold = None          # {"text", "spot"} while the guided story waits for the presenter
        self.baseline = CameraOnlyMonitor(self.bundle)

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
        elif kind == "continue":
            self.hold = None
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
                if a[0] == "chapter":
                    self.chapter = {"n": a[1], "title": a[2], "of": len(CHAPTERS)}
                elif a[0] == "focus":
                    self.focus = list(a[1])
                elif a[0] == "hold":
                    self.hold = {"text": a[1], "spot": list(a[2])}
                elif a[0] == "cmd":
                    self.world.command(a[1], **a[2])
                elif a[0] == "fault":
                    self.net.set_fault(a[1], a[2])
                elif a[0] == "end":
                    self.done_script = True
                    self.mode = "free"
                    self.world.autonomous = True
                    self.chapter, self.focus = None, []
                    self.story_end = True

    # -------------------------------------------------------------------- step
    def step(self) -> dict:
        if not self.done_script:
            self._run_script()
        w = self.world.step()
        _, packets = self.net.read(w)
        frame = self.engine.step(packets)
        frame["baseline"] = self.baseline.step(packets["camera"])
        self.frames += 1
        frame["truth"] = {"state": w.activity, "label": STATE_LABELS[w.activity],
                          "x_m": round(w.x * ROOM_W_M, 2), "y_m": round(w.y * ROOM_H_M, 2),
                          "tv": w.tv, "impact": w.impact}
        frame["faults"] = self.net.faults()
        frame["mode"] = self.mode
        frame["caption"] = self.caption
        if self.mode == "guided" and not self.done_script:
            frame["progress"] = round(min(w.t / GUIDED_SCRIPT[-1][0], 1.0), 3)
            frame["chapter"] = self.chapter
            frame["focus"] = self.focus
            frame["hold"] = self.hold
        if self.story_end:
            frame["story_end"] = True       # sent once, on the tick the guided story finishes
            self.story_end = False
        return frame


def guided_events() -> List[dict]:
    return [{"t": t, "caption": c} for t, _, c in GUIDED_SCRIPT if c]


def guided_chapters() -> List[dict]:
    return [{"t": t, "n": n, "title": title} for t, n, title in CHAPTERS]


class CameraOnlyMonitor:
    """Live copy of the benchmark's camera-only baseline ("a typical camera monitor").

    Camera classifier + HMM forward step, exactly as `benchmark.run_baselines` scores it: while the
    camera is down it has no answer and cannot alert; whatever the camera sends (even a dark or
    frozen image) is taken at face value. A fall alert is P(fallen) >= 0.6, the benchmark threshold.
    """

    def __init__(self, bundle: ModelBundle):
        self.b = bundle
        self.post = bundle.pi.copy()
        self.log_pi = np.log(bundle.pi)

    def step(self, cam: Optional[np.ndarray]) -> dict:
        lp = np.log(np.maximum(self.b.A.T @ self.post, 1e-300))
        available = cam is not None
        if available:
            lp = lp + np.log(self.b.classify("camera", cam)) - self.log_pi
        post = np.exp(lp - lp.max())
        post /= post.sum()
        self.post = 0.9995 * post + 0.0005 / S
        if not available:
            return {"available": False, "state": None, "label": None, "p": None, "fall_alert": False}
        top = int(np.argmax(self.post))
        return {"available": True, "state": STATES[top], "label": STATE_LABELS[STATES[top]],
                "p": round(float(self.post[top]), 3),
                "fall_alert": bool(self.post[IDX["fallen"]] >= 0.6)}
