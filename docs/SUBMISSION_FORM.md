# SNH'26 submission form: answers to paste

Fill in the fields marked [YOU] yourself. Paste the rest as written.

| Field | Answer |
|---|---|
| Registration ID | [YOU] your SNH registration ID |
| Project ID | SNH-AI-04 (check this matches the ID on your selection email) |
| Full Name | [YOU] |
| Email ID | [YOU] |
| Mobile Number | [YOU] |
| PPT (Drive Link) | [YOU] Drive link to the deck exported as PDF, shared as "Anyone with the link can view" |
| GitHub / Source Code | https://github.com/SagarAgarwal2/snih |
| Demo Video | [YOU] YouTube (unlisted) or Drive link, under 5 minutes |

---

## Problem Statement

Elderly people living alone are increasingly monitored by home sensors (camera, microphone, floor sensor, motion & air sensor), but those sensors fail in ordinary ways. Cameras are switched off for privacy or go dark at night, Wi-Fi drops, batteries die, and some sensors freeze or turn noisy while still sending data. Today's safety AI then does one of two dangerous things: it reports "sensor unavailable" and goes blind, missing a fall during the outage, or it keeps showing stale or filled-in data as if it were live. Both failures happen exactly when nobody is watching. We need an AI that keeps reasoning when sensors fail, without ever presenting a guess as something it saw. (Mapped challenge: SNH-AI-04, SenseFusion: AI for Missing-Sensor Intelligence.)

## Proposed Solution

Anumaan ("inference" in Sanskrit) is a missing-sensor intelligence engine. Every 0.5 seconds it:
1. checks each sensor's health (offline, frozen, noisy, drifting, or disagreeing with the others) and gives it a trust score;
2. fuses only trustworthy evidence, with a trust-weighted probabilistic model (IO-HMM) and learned fall detectors;
3. estimates any missing sensor from the others with neural-network ensembles, with a calibrated 90% error band;
4. tags every output as SEEN or ESTIMATED: an estimated fall asks someone to check, a fall seen on camera escalates straight away;
5. checks its own guesses when a sensor comes back and re-tunes its confidence.

Estimates are never fed back in as evidence, so it cannot grow confident from its own guesses.

Results on 98 held-out test runs with sensors failing (all simulated; see "What this doesn't prove yet" on the Evaluation tab):
- Accuracy: 95.8% (standard ML: 70.2%).
- Falls caught: 94 of 94, at least 96% with 95% confidence (AI trained for missing sensors: 87 of 94 with about 31 false alarms an hour; standard ML: 54 of 94).
- False alarms: 0.37 per hour (standard ML: 8.6).
- Speed: 0.61 ms per update on one CPU core, with no GPU and no LLM.

The live demo shows Anumaan side by side with a typical camera monitor. In the dark, the camera monitor says "status unknown" and misses the fall, while Anumaan catches it. The demo also shows what the family's phone receives. A Chaos button breaks the camera plus random other sensors and then makes her fall, so judges can test it themselves. When sensors break, Anumaan tells the family which one to fix first, using measured numbers (for example, falls caught 1 of 20 → 20 of 20).

## Technologies Used

Python, NumPy (inference runtime), scikit-learn (training), FastAPI, Uvicorn, WebSockets, JavaScript, HTML5 Canvas, SVG, pytest, Docker, Hugging Face Spaces.
AI: multimodal sensor fusion, MLP classifiers, MLP ensembles for reconstruction, IO-HMM, calibrated uncertainty. No LLM, no tokens, no GPU.
