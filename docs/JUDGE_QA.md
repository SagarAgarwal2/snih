# Judge Q&A: likely questions, short answers

Every number here is reproducible: `python -m anumaan.benchmark` (accuracy, falls, calibration) and `python -m anumaan.perf` (speed, size). Answer in two sentences, then offer to show it live.

---

## The idea

**Q: What is Anumaan, in one line?**
An AI that keeps understanding a home when sensors fail, and always says whether each conclusion was *observed* or *inferred*.

**Q: Why the name?**
In Indian logic (Nyaya), *pratyakṣa* is direct perception and *anumāna* is inference. That distinction is the whole product: every value on screen is tagged OBSERVED, LOW TRUST, INFERRED or UNAVAILABLE.

**Q: How is this different from normal sensor fusion (Kalman filter, late fusion, multimodal transformer)?**
Normal fusion assumes every input is present and honest. Missing values get zero-filled or held, and a frozen or noisy sensor is trusted like a healthy one. Anumaan adds four things:
1. It decides how much to trust each sensor before fusing.
2. It rebuilds missing sensors with calibrated uncertainty.
3. It never feeds those rebuilt values back in as evidence.
4. It grades its own guesses when a sensor returns.

In the ablation, removing just the health monitor raises false fall alarms from 0.37 to 3.8 per hour.

**Q: What is actually new here?**
- Provenance on every output, which also drives the alerts: an inferred fall asks for verification, an observed one escalates.
- Self-grading on reconnect: the system compares what it inferred during the outage with what the sensor sees when it returns, then re-tunes its own uncertainty.
- A trust score that combines availability, liveness, noise and cross-sensor agreement, and directly weights the fusion.

---

## Accuracy and honesty

**Q: It shows ">99% fallen" with the camera off. Isn't that overconfident?**
It is measured, not assumed. Calibration error under faults is 0.040 (standard ML: 0.291), and with the camera offline it is 0.046. A high number appears only when independent sensors agree: an impact on the microphone, the same impact on the floor sensor, then stillness. Even then, the alert says "FALL SUSPECTED (inferred), verifying" and does not claim it was seen. With no evidence at all, confidence drops instead of staying high (next question).

**Q: What happens if all sensors fail?**
Within 1 s it raises its own critical alert: "NO SENSOR COVERAGE - ... Anumaan cannot perceive the resident. Last sensed: cooking at t=14s. Check in now." The situation badge switches to NO SENSOR COVERAGE with a running timer, and every value is tagged INFERRED or UNAVAILABLE. Confidence then fades toward the prior instead of staying high. In a test where the resident was sitting and all four sensors were cut, confidence went from 99% to 87% after 20 s, 71% after 60 s and 55% after 2 min. When any sensor comes back, a "coverage restored after Ns" alert follows and the outage-time inferences are checked. The system never pretends to see.

**Q: And if two fail?**
That is a benchmark scenario: camera and microphone offline for 5 minutes. Results:
- Situation accuracy 90.0% (standard ML: 40.6%).
- 100% of falls detected (standard ML: 0%).
- 0.51 false alarms per hour.
- Position error 0.20 m.
- The 90% uncertainty band contained the true position 97% of the time.

**Q: Your "standard ML" baseline just fills missing sensors with zeros. Isn't that a straw man?**
We added the usual modern fix as a sixth method: the same kind of fused model, trained with whole sensors randomly switched off and told which ones are missing (modality dropout). It is much better than zero-fill: 88.5% accuracy and 87 of 94 falls. But it has no health monitor, so a sensor that is frozen, dark or noisy still counts as present, and it raises about 31 false alarms an hour (most in the cascading-failure scenario). Anumaan: 95.8%, 94 of 94, 0.37 an hour. The gap is the health monitor plus honest labels, not a weak opponent.

**Q: Couldn't 95.8% just be a lucky set of test episodes?**
Every headline number has a 95% range from resampling the test episodes 2,000 times: accuracy 94.4–97.1% against standard ML's 68.6–71.8%, and false alarms 0.07–0.73 per hour against 5.7–11.8. The ranges don't come close to overlapping. For falls, an exact binomial interval on 94 of 94 gives 96.2–100%, so the honest claim is "at least 96%", not "100%".

**Q: Your fall alert delay is zero. Really?**
At the system's resolution, yes: all 94 alerts fired in the same 0.5 s update as the impact, because the microphone and floor sensor register the impact itself. On real hardware, the audio or pose model's own processing time comes on top of that. We state it as "same update", not "zero latency".

**Q: Which scenario is weakest?**
Cascading failures, where four faults overlap. Accuracy is still 96.4% and every fall is still caught. But false alarms rise to 2.1 per hour, position error to 0.49 m, and the 90% band only covers 82%. We report this rather than hide it, and it is the first target for per-home calibration.

**Q: How do you detect a broken sensor that still sends data?**
Four checks run every 0.5 s:
- **Missing packets:** the sensor is OFFLINE.
- **Identical readings repeated:** the sensor is STUCK.
- **Roughness above the calibrated normal:** the sensor is DEGRADED.
- **Readings that contradict a reconstruction from the other trusted sensors:** the sensor is INCONSISTENT. This catches drift and a dark camera.

After any fault, the sensor returns on a 10-tick probation with trust ramping back up.

**Q: Couldn't the model just learn to trust its own reconstructions and spiral?**
No, by design. Reconstructions are displayed and used for position, but they are never multiplied back into the fusion as evidence, so the system cannot become confident from its own guesses.

**Q: Could someone spoof a sensor?**
One sensor that disagrees with the rest is flagged INCONSISTENT and down-weighted. If most sensors were tampered with in the same way, the system would be fooled. Cryptographic sensor authentication belongs in the deployment layer.

---

## Data and realism

**Q: Why simulated data?**
Two reasons:
- The metrics need exact ground truth: the true activity every 0.5 s, the true position, the exact fall time. No public multimodal home dataset has falls with injected camera, microphone and vibration failures.
- Staging real falls with older adults is unsafe and unethical.

The simulator is physics-based (daily-routine model, continuous motion, CO₂ and heat), includes confounders such as TV speech and dropped pans, and the benchmark uses held-out seeds.

**Q: Will it work on real sensors?**
The engine consumes the same features real edge devices produce: presence and posture from a pose model, sound events from an audio tagger, floor impact energy, and CO₂ or temperature. Real hardware connects through small feature adapters, and the health thresholds come from the 99.5th percentile of clean data, so recalibrating on a day of real data from the home is enough. Uncertainty also re-tunes itself online after each outage. The roadmap includes a pilot with an RTSP camera, a USB microphone, a geophone and an ESP32 ambient node.

**Q: How much data did you train on? Any leakage?**
140 training and validation episodes, about 23 hours at 2 Hz. The benchmark uses 112 separate episodes (98 with sensors failing, 14 all-healthy as a check) with seeds never used in training. τ and the uncertainty scales are chosen on validation only.

**Q: Where is the ML, and where are the rules?**
Learned from data:
- per-sensor classifiers;
- reconstruction ensembles (5 networks per sensor, trained with random sensor dropout);
- fall-onset detectors;
- the activity transition matrix;
- the fusion temperature;
- the uncertainty scales;
- the health thresholds.

Hand-set: only the alert on/off levels (fall at P ≥ 0.6, clear below 0.2) and the probation length.

---

## Users, privacy, safety

**Q: Who uses this, and what do they see?**
Families see the **Family's phone** view: a status line ("Camera off · still monitoring"), what's happening in plain words with "seen on camera" or "estimated", and only messages that need them: possible fall (estimated, we're checking), fall confirmed (act now), can't see the home. Routine sensor faults never ping the phone. Caregivers and operators get the full dashboard. Operators can export an audit log: every decision with its evidence, sensor trust scores and observed or inferred tags, as JSON, from the Alerts panel.

**Q: Privacy? There's a camera in someone's home.**
Only features leave the device: presence, position, posture and motion level, never video. The point of the project is that monitoring keeps working without the camera. It can be switched off in bathrooms, bedrooms or at night, and the microphone, floor and ambient sensors still catch falls (100% recall in the camera-offline scenarios).

**Q: What happens after the alert? Does anyone actually get called?**
The phone view shows the escalation ladder: for a fall seen on camera, the family is alerted at once, then a neighbour, then an ambulance (108) if nobody responds; for an estimated fall it first calls her to check. One tap on "I'm on it" stops the ladder. In the demo the timings are shortened and nothing is really sent; a product would use SMS or WhatsApp.

**Q: What would it cost?**
Roughly ₹6,000–9,000 of hobby-grade parts without a camera (a Raspberry Pi-class hub plus three small Wi-Fi sensor nodes), ₹8,000–11,500 with one; one-time, no subscription for the AI. The breakdown is on the How it works tab. These are rough retail estimates, not a quote.

**Q: What if it misses a fall, or raises a false alarm?**
Both are measured. Under faults, it detected all 94 real falls inside failure windows (exact 95% range 96.2–100%) with 0.37 false alarms per hour. Standard ML detected 54 of 94 with 8.6 false alarms per hour. Because inferred alerts ask for verification first, a false inferred alarm costs a check-in call, not an ambulance.

---

## Engineering and scale

**Q: How would you know if the live demo breaks during judging?**
The server logs one JSON line per session start, end, rejected message and error. `/api/metrics` reports uptime, active sessions, errors, tick time (median, 95th percentile, max) and anonymous counts (how many visitors opened the results, finished the story, ran Chaos). `/api/health` also says whether the result tables were made with the model that is loaded, so a stale table can't slip through.

**Q: What stops one visitor from breaking it for everyone?**
Every message is checked (only known commands, fault types and rooms are accepted; anything else is ignored and logged), each visitor can hold at most 4 tabs, messages are rate-limited, and the model runs off the server's event loop. A bad message used to end that visitor's session; now it is simply ignored.

**Q: How fast is it, and how big?**
- 0.61 ms per update on one CPU thread, about 770× real time, so one core can follow about 770 homes.
- 150k parameters in 1.2 MB of models.
- 33 MB process memory.
- Runtime needs only numpy: no PyTorch and no GPU.

**Q: How does it scale to many homes?**
Each home is an independent engine object holding only a few minutes of sensor history. Homes shard across processes and machines with no coordination. It is small enough to run on an edge hub inside the home, which also keeps data local.

**Q: Can it take other sensors, like wearables or bed mats?**
Yes. Sensors are configured in `config.py`: add a feature list, retrain, and the health monitor, reconstruction, provenance and dashboard pick it up. The same engine fits factories, vehicles and buildings, wherever "sensor unavailable" is not acceptable.

**Q: How do we know it's not hard-coded for the demo?**
- Free mode lets you inject any fault at any time.
- The guided story replays live, with nothing pre-recorded.
- The benchmark runs 112 held-out episodes across 8 scenarios and 6 methods.
- `pytest` covers fault detection, reconstruction, fall alerts and total sensor loss.
- You can export the audit log for any run and check it.

---

## If asked to show something

| Question | Show |
|---|---|
| "Does it really work without the camera?" | Guided demo at 30 s (camera off), then the fall at 50 s: "FALL SUSPECTED (inferred)" |
| "How do you know your guess was right?" | Guided demo at 64 s: camera returns, self-check report with position error and state confirmed |
| "What if everything fails?" | Free mode → **Kill** on all four sensors: NO SENSOR COVERAGE alert and badge |
| "Broken but still sending?" | Free mode → Microphone → Noisy (DEGRADED), Vibration → Frozen (STUCK) |
| "Numbers?" | Evaluation tab: benchmark table, calibration and the Efficiency panel |
| "Is it explainable?" | Situation panel explanation, then **Export audit log** |
