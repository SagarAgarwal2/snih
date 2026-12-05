# Anumaan — missing-sensor intelligence

**An AI that knows the difference between what it saw and what it guessed.**

SNH'26 · AI Track · **SNH-AI-04 SenseFusion**

> Classical Indian logic separates *pratyakṣa* (direct perception) from *anumāna* (inference).
> Anumaan builds that distinction into every value it outputs.

**Live demo:** [tnbtsper30-projecti.hf.space](https://tnbtsper30-projecti.hf.space) (opens straight into the guided demo) · **Code:** [GitHub](https://github.com/SagarAgarwal2/snih) · **Demo video:** `<add link>`

---

## The problem

Home-safety AI for elderly people living alone depends on sensors that fail in ordinary ways. Cameras go dark at night, can't be installed in bathrooms, get unplugged, or freeze. Microphones pick up interference. IoT sensors drop off Wi-Fi.

Today's systems handle this badly in one of two ways:

- **They stop:** "camera unavailable". A fall during the outage goes unnoticed.
- **They pretend:** the last frame keeps being shown, or missing values are silently filled in, and stale or invented data is presented as if it were live.

Both are dangerous exactly when it matters most.

## Who it's for

- **Elderly people living alone, and their families**, who want safety without 24/7 cameras everywhere.
- **Caregivers and assisted-living operators** monitoring many residents, who need to know which alerts are confirmed and which need a check.
- **Any multi-sensor system** where sensors fail: factories, vehicles, smart buildings. The engine has no knowledge of what each sensor is.

## What Anumaan does

| Required by SNH-AI-04 | How Anumaan does it |
|---|---|
| Detect missing or degraded modalities | Per-sensor health monitor: missing packets, frozen readings, noise against a calibrated normal, and **cross-sensor consistency** (can the other trusted sensors explain this reading?). Status: LIVE / DEGRADED / INCONSISTENT / STUCK / OFFLINE / RECOVERING |
| Estimate reliability of remaining modalities | A continuous **trust score (0–1)** per sensor, which directly weights that sensor's vote in fusion |
| Generate a temporary representation of missing information | **Cross-modal reconstruction:** an ensemble predicts the missing sensor's readings (for example the camera's position and posture estimate) from the trusted sensors plus memory of the last good reading |
| Quantify uncertainty | Ensemble disagreement + an outage-length-aware residual, **calibrated so 90% bands contain the truth 90.9% of the time** (measured). The uncertainty halo grows the longer a sensor is gone |
| Never present inference as observation | Every value carries a provenance tag: `OBSERVED` / `LOW TRUST` / `INFERRED` / `UNAVAILABLE`. Alerts state their basis: *"FALL SUSPECTED, inferred without camera; verifying"* vs *"FALL CONFIRMED by camera"*. Enforced in code and covered by tests |
| Recalibrate when the sensor returns | Probation period before full trust; a **self-check** that grades the outage-time inferences against what the returning sensor actually sees; online re-tuning of the uncertainty scale |

Beyond the brief:

- **Safety escalation tied to the basis:** an inferred fall triggers verification (call the resident, caregiver on standby); an observed fall escalates directly.
- **Event-aware transitions (IO-HMM):** trained fall-onset detectors raise the fall-transition probability at the moment of an impact, so falls from sitting or lying are caught too.
- **Total-loss alarm:** if every sensor is offline or untrusted for 1 s, a critical *NO SENSOR COVERAGE* alert names the last sensed situation and asks for a check-in; the situation badge shows how long it has lasted, and confidence visibly fades instead of coasting.
- **One-line answer, Simple and Expert views:** a large status line answers "is she OK?" in plain words, with *seen on camera* or *estimated, not seen* always next to it (e.g. "Maa is probably OK · Cooking", "Possible fall"). The default **Simple** view shows only that, the room map, why Anumaan thinks so, the family's phone and four sensor chips; **Expert** shows every probability, trust score, the timeline and the alert log. Fault buttons appear only in Free mode (one "Break a sensor" menu in Simple view).
- **Side-by-side with a typical camera monitor:** the right side of the status line runs the benchmark's camera-only system live next to Anumaan. When the camera goes off it says "status unknown"; when she falls in the dark it raises no alert while Anumaan says *Fall suspected (estimated)*.
- **"Fix this sensor first":** when sensors break, a card in the Sensors panel says which repair matters most and by how much, e.g. *Fix the floor sensor first: falls caught 1/20 → 20/20*. It comes from a measured table (`python -m anumaan.sensor_value`): the full engine run on the same 20 held-out episodes for all 16 combinations of offline sensors. The table is on the Evaluation tab too.
- **Chaos button:** one click breaks the camera plus 1–2 random other sensors (offline, dark, frozen or noisy); 8 s later she falls. A banner reports whether the fall was caught, how fast, and what the camera-only system did. In 40 random chaos runs Anumaan caught 36 falls, the camera-only system 10; every miss had the camera, microphone and floor sensor all broken, and the fix-first card then points at the floor sensor (1/20 → 20/20).
- **Presenter-paced guided story:** 5 chapters with 4 automatic pauses at the key moments (the relevant panels are spotlighted, Space continues), ending in a scorecard of what just happened.
- **Caregiver phone view:** a live phone mock-up shows what the family actually receives, in plain words: "Possible fall, estimated, not seen: we're calling her to check" vs "Fall confirmed by camera: please act now" vs "Can't see the home". It stays quiet for routine sensor faults (only a status line changes), so families aren't trained to ignore it.
- **Escalation ladder on the family's phone:** a seen fall alerts the family, then a neighbour, then an ambulance (108) if nobody responds; an estimated fall first calls her to check. "I'm on it" stops it. Demo timings are shortened and nothing is really sent.
- **Session summary and sensor health log:** in Free mode, **Summary** recaps falls caught, what the camera monitor did, sensor failures handled and how much of the time Anumaan was estimating; the self-check panel shows each sensor's uptime and failures this session.
- **Honest about its limits:** the Evaluation tab has a "What this doesn't prove yet" section (simulated homes, one person and room, hardware not built, small test) and the How it works tab a rough parts list with costs.
- **Downloadable audit log:** one click in the Alerts panel exports the last 20 minutes of decisions as JSON: each with its evidence, every sensor's status, trust and provenance, reconstructed values with uncertainty, alerts, and self-check reports, plus a summary (share of time inferred, per-sensor status shares, fall alerts and their basis). Demo-only metadata (injected faults, ground truth) is kept in a separate, labelled field.

## Results

Benchmark on **held-out** simulated episodes (14 per scenario, 500 s each; 94 real falls across the 7 failure scenarios). Each scenario injects a failure for 5 minutes, with a real fall inside the failure window. Every method uses the same training data; only the handling of failures differs. **Trained with missing sensors** is the usual modern fix (an early-fusion model trained with whole sensors randomly switched off and told which are missing): it copes when a sensor disappears, but it has no health monitor, so frozen, dark or noisy sensors still count as present, and its false alarms explode (about 31 an hour, most of them in the cascading-failure scenario). Reproduce with `python -m anumaan.benchmark`.

| Averaged over the 7 failure scenarios (95% range in small print) | Standard ML (zero-fill) | Last-value hold | Trained with missing sensors | Camera-only | **Anumaan** |
|---|---|---|---|---|---|
| Situation accuracy | 70.2% <sub>68.6–71.8</sub> | 79.4% <sub>77.4–81.4</sub> | 88.5% <sub>87.0–90.1</sub> | 64.1% <sub>62.8–65.4</sub> | **95.8%** <sub>94.4–97.1</sub> |
| Falls detected within 10 s (all 7 scenarios) | 54/94 <sub>46.8%–67.6%</sub> | 67/94 <sub>61.0%–80.1%</sub> | 87/94 <sub>85.3%–97.0%</sub> | 45/94 <sub>37.5%–58.4%</sub> | **94/94** <sub>96.2%–100.0%</sub> |
| False fall alarms per hour | 8.59 <sub>5.73–11.75</sub> | 9.70 <sub>6.69–13.22</sub> | 30.93 <sub>22.63–39.67</sub> | 1.69 <sub>0.44–3.23</sub> | **0.37** <sub>0.07–0.73</sub> |
| Offline or frozen data shown as a live observation | 38.5% | 100.0% | 38.5% | 38.5% | **0.16%** |
| Calibration error (ECE, lower is better) | 0.291 <sub>0.274–0.306</sub> | 0.198 <sub>0.178–0.218</sub> | 0.108 <sub>0.092–0.124</sub> | 0.149 <sub>0.135–0.162</sub> | **0.040** <sub>0.027–0.055</sub> |

Ranges: percentile bootstrap over episodes (2,000 resamples); fall counts use an exact binomial interval. Every one of Anumaan's 94 fall alerts fired in the **same 0.5 s update** as the impact (the system's time resolution). Reconstructed positions: the 90% band contained the truth **90.9%** of the time (95% range 88.9–92.8%).

The 0.16% is the one tick a frozen sensor needs before it can be told apart from coincidence: a frozen sensor is rejected on its 3rd identical reading. An offline sensor is never shown as observed.

**What these numbers do not show yet:** everything here is simulated. The test runs are new to the models but come from the same simulator, one person in one room, with no visitors or pets. 94 falls supports "at least 96% of falls caught" at 95% confidence, not "100%". The next steps are a public fall-detection dataset recorded with real people, then a small pilot in real homes.

**Ablation:** Anumaan *without* the health monitor reaches 93.2% accuracy, but 3.8 false alarms per hour and 38.5% false observations. Trust estimation is what makes it both safe and honest.

### Situation accuracy

| Scenario | Standard ML | Last-value hold | Dropout-trained | Camera-only | **Anumaan** |
|---|---|---|---|---|---|
| All sensors healthy | 97.9% | 97.9% | 97.1% | 98.2% | **98.3%** |
| Camera offline (5 min) | 49.0% | 73.5% | 94.0% | 40.0% | **95.2%** |
| Camera + microphone offline | 40.6% | 65.4% | 89.0% | 40.0% | **90.0%** |
| Camera degraded (lights off) | 88.6% | 88.6% | 95.7% | 64.8% | **96.4%** |
| Camera frozen frame | 60.6% | 60.6% | 71.6% | 56.9% | **95.7%** |
| Microphone drifting | 97.6% | 97.6% | 91.8% | 98.2% | **98.3%** |
| Vibration sensor noisy | 97.6% | 97.6% | 96.4% | 98.5% | **98.5%** |
| Cascading failures | 57.4% | 72.7% | 81.2% | 50.1% | **96.4%** |

### Falls detected within 10 s

| Scenario | Standard ML | Last-value hold | Dropout-trained | Camera-only | **Anumaan** |
|---|---|---|---|---|---|
| All sensors healthy | 100.0% | 100.0% | 100.0% | 83.3% | **100.0%** |
| Camera offline (5 min) | 0.0% | 64.3% | 100.0% | 0.0% | **100.0%** |
| Camera + microphone offline | 0.0% | 0.0% | 100.0% | 0.0% | **100.0%** |
| Camera degraded (lights off) | 100.0% | 100.0% | 100.0% | 100.0% | **100.0%** |
| Camera frozen frame | 42.9% | 42.9% | 78.6% | 0.0% | **100.0%** |
| Microphone drifting | 100.0% | 100.0% | 76.9% | 84.6% | **100.0%** |
| Vibration sensor noisy | 100.0% | 100.0% | 92.3% | 92.3% | **100.0%** |
| Cascading failures | 61.5% | 92.3% | 100.0% | 61.5% | **100.0%** |

### Efficiency and scale

Measured with `python -m anumaan.perf` (single thread, Apple Silicon laptop, engine only, 1000 s episode with cascading failures):

| Metric | Value |
|---|---|
| Time per update (mean / 99th percentile) | **0.61 ms / 0.79 ms** (an update is due every 500 ms) |
| Headroom | **~770× faster than real time**, so one CPU core can follow **~770 homes** live |
| Model size | **150k parameters, 1.2 MB** for all classifiers, reconstruction ensembles and calibration |
| Memory | **33 MB** for the whole Python process |
| Runtime dependencies | **numpy only** (no ML framework, no GPU, no pickle files) |

## Architecture

```mermaid
flowchart LR
    S[Sensor streams<br/>camera · mic · vibration · ambient] --> H[Health & trust<br/>missing · frozen · noise · consistency · probation]
    H --> F[Fusion<br/>trust-weighted product of experts<br/>× IO-HMM temporal prior]
    H --> R[Reconstruction<br/>ensembles from trusted sensors + memory<br/>calibrated uncertainty]
    F --> R
    F --> P[Provenance & alerts<br/>observed / low-trust / inferred / unavailable]
    R --> P
    P --> U[Dashboard · API · caregivers]
    H -. reconnect .-> C[Self-check<br/>grade outage inferences,<br/>re-tune uncertainty]
    C -.-> R
```

Every 0.5 s:

1. **Consistency check:** each sensor is reconstructed from the *other trusted* sensors (memory switched off); the residual z-score shows whether it is lying.
2. **Health and trust:** four signals (availability, liveness, noise, consistency) give a status and a trust weight. A single surprising reading (a real impact) can't discredit a sensor; only sustained disagreement can (z-scores are clipped and smoothed, roughness uses a median, and recovery needs a stricter threshold than failure).
3. **Self-check on reconnect:** compare the last reconstruction with the first real reading; log the position, posture and state error; adjust the uncertainty scale.
4. **Fusion:** `posterior ∝ prior(IO-HMM) × Π_m (p_m(state|x_m) / π)^(τ·trust_m)`. Fall-onset detectors on the microphone and vibration sensor inject a trust-weighted hazard into the transition step.
5. **Reconstruction** for every untrusted or missing sensor.
6. **Provenance** tagging, explanations and alerts.

### Design decisions worth defending

- **Guesses are never evidence.** Reconstructions go to the user, never back into fusion; this is unit-tested by feeding in garbage reconstructions and checking the belief doesn't change. Otherwise the system would grow confident from its own guesses.
- **Trust is earned and re-earned.** A reconnected sensor serves a 5 s probation and must agree with the others.
- **Honest numbers.** Probabilities above 99.5% are shown as ">99%"; uncertainty is calibrated and its coverage is measured.
- **Edge-light.** Models train in scikit-learn and export to plain numpy weights (about 1 MB, no pickle files); inference needs only numpy.

## Run it

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn server.app:app --port 8000      # open http://localhost:8000
```

The guided demo starts automatically. Pause and speed sit under the room map. Use **Free mode** to break sensors yourself (or **⚡ Chaos** for a random break plus a fall), and switch to **Expert** for every probability and the **Ground truth** toggle that reveals the hidden true state.

Python: developed and tested on 3.9; the Docker image and the Hugging Face Space use 3.11.

Retrain and re-benchmark (about 2 + 1.5 minutes on a laptop CPU):

```bash
python -m anumaan.train
python -m anumaan.benchmark
python -m anumaan.sensor_value   # how much each sensor matters (drives "Fix this sensor first")
pytest
```

Docker: `docker build -t anumaan . && docker run -p 7860:7860 anumaan`

### Monitoring the running demo

- `GET /api/health`: liveness, active sessions, uptime, and `results_match_model`, which is false if a result table was made with a different model than the one loaded.
- `GET /api/metrics`: sessions (active, total, rejected), messages (accepted, rejected, rate-limited), errors, tick time (median, 95th percentile, max against the 500 ms budget) and anonymous usage counts (results opened, story finished, Chaos run). No IP addresses or ids are stored.
- Logs: one JSON line per session start, end, rejected message and error.
- Limits: `MAX_SESSIONS` (default 40) in total and `MAX_PER_CLIENT` (default 4) tabs per visitor; control messages are validated and rate-limited, so a bad message is ignored instead of ending the session.

## Project structure

```
anumaan/
  config.py      situations, modalities, feature layout, room geometry
  world.py       ground-truth simulator: daily routine, motion, CO2/heat physics, confounders
  sensors.py     edge feature extractors + fault injection (offline, noisy, dark, frozen, drift)
  health.py      per-sensor health & trust
  engine.py      fusion, reconstruction, provenance, recalibration, alerts
  models.py      model bundle, reconstruction inputs, uncertainty
  nn.py          numpy-only MLP runtime (weights exported from scikit-learn)
  train.py       training + calibration pipeline
  benchmark.py   baselines, scenarios, metrics
  perf.py        latency, model size and memory measurement
  sensor_value.py  falls caught for every combination of broken sensors; fix-first ranking
  session.py     live demo session + scripted guided demo
server/app.py    FastAPI: dashboard, REST API, per-tab WebSocket stream
web/             dashboard (vanilla JS + canvas, no build step)
artifacts/       trained weights, calibration, benchmark.json, perf.json
docs/            submission text, demo script, deployment guide, judge Q&A
tests/           behavioural tests (honesty contract, faults, falls, recalibration, API)
```

## AI, model and dataset details

| Component | Details |
|---|---|
| Data | 120 training + 20 validation simulated episodes (10 min each, 2 Hz, about 20 h); benchmark uses disjoint seeds. A semi-Markov daily-routine model with continuous motion, room CO₂/heat physics, confounders (TV speech, dropped pans), 1 forced fall in 60% of episodes |
| Situations | empty, walking, sitting, cooking, resting in bed, fallen |
| Sensor features | Camera: presence, x, y, posture (3), motion · Microphone: level, speech, impact, appliance, footsteps · Vibration: energy, cadence, impact, footstep location, location age · Ambient: PIR motion, CO₂, temperature |
| Per-sensor classifiers | MLP 48-48. Single-tick validation accuracy: camera 99.1%, vibration 91.9%, microphone 75.7%, ambient 47.9% (weak sensors still help in fusion) |
| Fusion | Trust-weighted product of experts, τ = 0.5 (chosen for validation accuracy under random dropout), HMM transition matrix estimated from data, logistic fall-onset detectors (IO-HMM) |
| Reconstruction | 5-member MLP (64-64) ensembles per sensor, trained with random modality dropout and memory lags up to 7.5 min; aleatoric residual table by outage length × number of available sensors; global scale fitted for 90% coverage |
| Health thresholds | Calibrated on clean validation streams: 99.5th percentile of roughness and cross-modal residual |
| Runtime | numpy only; about 1 MB of weights; real time on one CPU core |

**Why simulated data?** Scoring "did it detect the fall while the camera was off?" needs exact ground truth: true activity, true position and true fall times, under controlled failures. That is impossible to label at scale with real recordings. The sensors emit the same kind of features real edge devices produce (person-detector box and pose, audio event probabilities, geophone energy and localization, ambient readings), so real hardware plugs in through a feature adapter, and the thresholds re-calibrate from a short clean recording.

## Limitations and roadmap

- **Real-sensor pilot:** feature adapters for an RTSP camera with a pose model, a USB microphone with an audio-event model, a geophone/accelerometer floor kit, and an ESP32 ambient node.
- **Live browser mode:** webcam + microphone + phone accelerometer as real inputs.
- **Personalisation:** per-home transition statistics and calibration learned online.
- **More modalities:** wearables, bed-pressure mats, smart plugs. The engine needs no changes.

## Licence

MIT, see [LICENSE](LICENSE).

## Tech stack

Python 3.9+ · NumPy · scikit-learn · FastAPI · Uvicorn (WebSockets) · vanilla JavaScript + Canvas · pytest · Docker
