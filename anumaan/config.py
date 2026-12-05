"""Shared constants: situations, modalities, feature layout and the room geometry."""
from __future__ import annotations

# One simulation / inference tick, in seconds.
DT = 0.5

# Latent situations the system reasons about.
STATES = ["empty", "walking", "sitting", "cooking", "resting", "fallen"]
STATE_LABELS = {
    "empty": "Room empty",
    "walking": "Walking",
    "sitting": "Sitting",
    "cooking": "Cooking",
    "resting": "Resting in bed",
    "fallen": "Fallen",
}
S = len(STATES)
IDX = {s: i for i, s in enumerate(STATES)}

# Sensor modalities and the features each one's edge processor emits (all in [0, 1]).
MODALITIES = ["camera", "audio", "vibration", "ambient"]
MODALITY_LABELS = {
    "camera": "Camera",
    "audio": "Microphone",
    "vibration": "Floor sensor (vibration)",
    "ambient": "Motion & air sensor (PIR / CO2 / temp)",
}
FEATURES = {
    "camera": ["presence", "x", "y", "standing", "sitting", "lying", "motion"],
    "audio": ["level", "speech", "impact", "appliance", "footsteps"],
    "vibration": ["energy", "cadence", "impact", "loc_x", "loc_y", "loc_age"],
    "ambient": ["motion", "co2", "temp"],
}
N_FEAT = {m: len(f) for m, f in FEATURES.items()}

# Fault modes that can be injected into a sensor channel.
FAULT_MODES = ["ok", "offline", "noisy", "frozen", "drift", "dark"]

# Room: normalized coordinates in [0,1]^2, rendered as a 6 m x 5 m studio flat.
ROOM_W_M = 6.0
ROOM_H_M = 5.0
ZONES = {
    "bed": (0.16, 0.22),
    "sofa": (0.20, 0.80),
    "kitchen": (0.84, 0.20),
    "door": (0.94, 0.92),
    "table": (0.62, 0.62),
}
ZONE_ACTIVITY = {"bed": "resting", "sofa": "sitting", "kitchen": "cooking", "door": "empty"}
