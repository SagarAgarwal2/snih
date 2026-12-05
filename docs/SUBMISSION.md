# SNH'26 submission — copy/paste text

Fill in the bracketed links before submitting.

---

**Track:** Artificial Intelligence (AI)
**Problem statement:** SNH-AI-04 — SenseFusion: AI for Missing-Sensor Intelligence

## Project title
Anumaan: missing-sensor intelligence that knows what it saw vs. what it inferred

## Problem statement
Home-safety AI for elderly people living alone depends on sensors that fail in ordinary ways: cameras go dark at night, can't be installed in bathrooms, freeze or disconnect; microphones pick up interference; IoT sensors drop off Wi-Fi. Today's systems either stop ("sensor unavailable"), missing a fall during the outage, or silently keep showing stale or filled-in data as if it were live. Both are dangerous exactly when safety matters most. We need an AI that keeps reasoning when a sensor fails, while never presenting a guess as an observation.

## Target users / stakeholders
Elderly people living alone and their families; caregivers and assisted-living operators who must know which alerts are confirmed and which need verification. The engine itself is modality-agnostic and applies to any multi-sensor system: factories, vehicles, smart buildings.

## Solution overview
Anumaan fuses four sensors (camera, microphone, floor vibration, ambient CO₂/temperature/motion) to track what is happening in a home: empty, walking, sitting, cooking, resting, or fallen. Every 0.5 s it:
1. checks each sensor's health (missing packets, frozen readings, noise, and cross-sensor consistency) and assigns it a trust score;
2. fuses only trustworthy evidence (a trust-weighted product of experts with an event-aware temporal model);
3. reconstructs any missing sensor from the trusted ones and memory, with calibrated uncertainty that grows with outage length;
4. tags every value OBSERVED, LOW TRUST, INFERRED or UNAVAILABLE, so a fall detected without the camera is raised as "FALL SUSPECTED (inferred), verifying" rather than claimed as seen;
5. when a sensor returns, puts it on probation, grades the inferences made during the outage against reality, and re-tunes its uncertainty.

## Key features
- Detects 5 failure types live: offline, noisy, dark, frozen, drifting
- Per-sensor trust score that directly weights fusion
- "Ghost" reconstruction of a missing camera (position and posture) with a 90% uncertainty halo
- Provenance tag on every value; alerts state whether they rest on observation or inference
- Fall detection that keeps working with the camera, or camera + microphone, offline
- Self-check report on reconnect (position error, posture, state, calibration update)
- Safety escalation that depends on the basis (verify an inferred fall, escalate an observed one)
- Live side-by-side with a typical camera monitor: it says "status unknown" and misses the fall in the dark; Anumaan catches it and labels it estimated
- "Fix this sensor first": tells the family which broken sensor to repair first, with measured numbers (e.g. falls caught 1/20 → 20/20)
- Chaos button: breaks the camera plus 1–2 random sensors, then she falls; a banner reports caught or missed and what the camera-only system did
- Caregiver phone view: what the family receives, in plain words, with "estimated, not seen" vs "seen on camera" on every message; routine sensor faults never ping the phone
- Total-loss alarm: "NO SENSOR COVERAGE" within 1 s if every sensor fails, naming the last sensed situation
- One-click audit log export (every decision with its evidence, sensor trust and observed/inferred tags, as JSON)
- Live dashboard with a 2-minute guided demo, free mode with fault-injection buttons, ground-truth toggle
- Reproducible benchmark against three conventional baselines plus an ablation

## Technology stack
Python, NumPy, scikit-learn (training), numpy-only inference runtime, FastAPI + Uvicorn (REST + WebSockets), vanilla JavaScript + HTML5 Canvas dashboard, pytest, Docker, Hugging Face Spaces (hosting).

## Technical architecture / workflow
Sensor streams → health & trust monitor (availability, liveness, roughness against a calibrated normal, cross-modal residual z-score, probation) → fusion (trust-weighted product of experts × IO-HMM temporal prior with fall-onset hazard) → reconstruction (5-member MLP ensembles per sensor; ensemble disagreement + outage-length-aware residual, scaled for 90% coverage) → provenance tagging, explanations and alerts → dashboard/API. On reconnect: self-check of outage inferences and online uncertainty re-scaling. Reconstructions are never fed back as evidence, so the system can't grow confident from its own guesses.

## Results (held-out benchmark: 7 failure scenarios, 98 episodes, 94 real falls inside the failure windows)
- Situation accuracy under faults: **95.8%** (95% range 94.4–97.1%; trained-with-missing-sensors 88.5%, standard ML 70.2%, camera-only 64.1%)
- Falls detected within 10 s: **94 of 94** (exact 95% range 96.2–100%; trained-with-missing-sensors 87 of 94, standard ML 54 of 94, camera-only 45 of 94), every alert in the same 0.5 s update as the impact
- False fall alarms: **0.37/hour** (95% range 0.07–0.73; standard ML 8.6/hour)
- Offline/frozen data presented as live: **0.16%** (last-value hold 100%, standard ML 38.5%)
- Calibration error (ECE): **0.040** (95% range 0.027–0.055; trained-with-missing-sensors 0.108, standard ML 0.291)
- 90% uncertainty bands contain the truth **90.9%** of the time
- Efficiency: **0.61 ms per update** (about 770× faster than real time, so one CPU core can follow about 770 homes), **1.2 MB** of models, numpy-only runtime

## AI / model / dataset details
- Data: 120 training + 20 validation simulated episodes (about 20 h at 2 Hz) from a physically motivated simulator: daily-routine semi-Markov model, continuous motion, room CO₂/heat physics, confounders (TV speech, dropped pans), five injected fault types. The benchmark uses disjoint seeds. Simulation is needed for exact ground truth (true activity, position, fall times); the sensors emit the same features real edge devices produce, so real hardware plugs in via feature adapters.
- Models: per-sensor MLP classifiers (48-48); fusion temperature τ = 0.5 chosen on validation; HMM transition matrix estimated from data; logistic fall-onset detectors; 5-member MLP (64-64) reconstruction ensembles per sensor trained with modality dropout and memory lags up to 7.5 min.
- Calibration: health thresholds from the 99.5th percentile on clean validation streams; reconstruction intervals scaled for 90% coverage.
- Runtime: numpy-only inference, 150k parameters (1.2 MB), 0.61 ms per update on one CPU thread (measured; reproducible with `python -m anumaan.perf`).

## Potential impact / practical value
Falls are a leading cause of injury for older adults, and the most dangerous moments are the ones nobody sees. Anumaan keeps monitoring through the failures that real homes guarantee (darkness, privacy zones, disconnections) and is honest about how much it knows, so caregivers can trust its alerts. The same engine applies to industrial condition monitoring, vehicles and smart buildings, wherever "sensor unavailable" is not acceptable.

## Links
- GitHub: https://github.com/SagarAgarwal2/snih
- Live demo: https://tnbtsper30-projecti.hf.space  (Space page: https://huggingface.co/spaces/tnbtsper30/projecti)
- Demo video: [YouTube/Drive link]
- Documentation: README in the repository
