# Demo video script (about 3 minutes)

## Recording setup
- Run locally: `uvicorn server.app:app --port 8000` and open http://localhost:8000 in Chrome, full screen, at about 1440×900 or larger.
- Recorder: macOS **Cmd+Shift+5** → "Record Selected Portion" (or OBS). Turn the microphone on for the voice-over, or record the voice separately.
- Click **Guided demo** to restart the story from t = 0 just before you begin. Keep speed at **1×**.
- Turn on **Ground truth** at around t = 40 s (it lets viewers see the inferred position is close to reality).
- Practise once. The story is time-locked, so speak to the captions.

## Script

| Time | On screen | Say |
|---|---|---|
| 0:00–0:15 | Title / dashboard idle | "Home-safety AI fails in the most ordinary ways: the lights go off, a camera disconnects, a sensor freezes. Most systems then either stop, or keep showing old data as if it were live. This is Anumaan, an AI that keeps reasoning when sensors fail, and always tells you what it *saw* versus what it *inferred*." |
| 0:15–0:30 | Guided demo starts; all sensors LIVE; Cooking, OBSERVED | "Four sensors (camera, microphone, floor vibration and ambient air) are fused into one situation estimate. Right now the camera confirms the others, so the situation is tagged OBSERVED." |
| 0:30–0:45 | t ≈ 20 s: camera DARK, trust falls | "Lights off. The camera image turns to noise. Anumaan measures each sensor's health live: this one's noise is double its normal level, so its trust drops and its vote is down-weighted." |
| 0:45–1:05 | t ≈ 30 s: camera OFFLINE, amber ghost + halo | "Now the camera is gone. Instead of 'sensor unavailable', Anumaan reconstructs it from the other sensors and memory. The amber ghost is an inference, never shown as an observation, and its uncertainty halo grows the longer the camera is missing." *(toggle Ground truth on)* "The white diamond is the hidden truth; the AI never sees it." |
| 1:05–1:30 | t ≈ 50 s: FALL; red banner "FALL SUSPECTED · INFERRED" | "A fall. The microphone hears the impact and the floor feels it, then everything goes still. The alert is honest: FALL SUSPECTED, inferred without the camera. It starts verification, calling the resident with a caregiver on standby, instead of claiming it saw the fall." *(point at the Family's phone)* "And this is what the family gets: 'Possible fall, estimated, not seen. We're calling her to check.'" |
| 1:30–1:55 | t ≈ 64–73 s: camera RECOVERING → FALL CONFIRMED; self-check card | "The camera comes back, but it has to earn trust again through a short probation. The family's phone upgrades to 'Fall confirmed, seen on camera, please act now.' Then Anumaan grades its own guesses: it inferred a fall, the camera confirms it, position error about a quarter of a metre, posture correct. It also re-tunes its uncertainty from this outcome." |
| 1:55–2:15 | t ≈ 82–110 s: mic DEGRADED, vibration STUCK | "Two more failures: interference on the microphone is detected and down-weighted, and the vibration sensor freezes. Identical readings are physically implausible, so they're rejected and never treated as live data." |
| 2:15–2:45 | Evaluation tab: KPI tiles, then accuracy table | "Does it work? On held-out scenarios with a real fall during the failure: 96% situation accuracy versus 70% for a standard model, with tight 95% ranges, all 94 falls caught versus 54, false alarms down from 8.6 to 0.4 per hour, and broken data shown as live just 0.16% of the time versus up to 100%." |
| 2:45–3:00 | How it works tab: pipeline + honesty contract | "Health and trust, fusion, reconstruction with calibrated uncertainty, provenance on every value, and a self-check on reconnect, in about a megabyte of numpy weights. Anumaan: knowing what you saw, and what you inferred." |

## Tips
- If a moment passes too fast, press **Pause** (❚❚) and talk over the paused frame, then resume.
- Export at 1080p. Keep it under about 3 minutes. Upload to YouTube (unlisted) or Google Drive with "anyone with the link can view".
