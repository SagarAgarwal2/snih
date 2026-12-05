# Demo video script (about 3 minutes)

## Recording setup
- Run locally: `uvicorn server.app:app --port 8000` and open http://localhost:8000 in Chrome, full screen, at about 1440×900 or larger.
- Recorder: macOS **Cmd+Shift+5** → "Record Selected Portion" (or OBS). Turn the microphone on for the voice-over, or record the voice separately.
- Click **Guided demo** just before you begin, so the story restarts from t = 0. Keep the speed at **1×**.
- The story runs in **5 chapters** and **pauses by itself 4 times** (the caption turns blue and says YOUR TURN, and the panel that matters is highlighted). Say your line, then press **Space** or **Continue ▶**. You set the pace, so there's no need to rush.
- Keep your eye on the big **status line** under the caption: Anumaan's answer on the left ("Maa is OK", "Possible fall", always with *seen* or *estimated*), a typical camera monitor on the right. That contrast is the pitch.
- Stay in **Simple** view for the story. Switch to **Expert** only if a judge asks to see the probabilities, trust scores or alert log.
- Practise once.

## Script

| Moment | On screen | Say |
|---|---|---|
| Before you press play | Dashboard | "Elderly people living alone have sensors at home. But sensors fail: the camera's off for privacy, the Wi-Fi drops, a sensor freezes. Most systems then go blind or give wrong answers. Anumaan keeps watching, and it always tells you whether it *saw* something or is *guessing*." |
| Chapter 1 · A normal morning | All sensors working, "Cooking · SEEN" on both sides | "Four sensors: camera, microphone, floor and air. Everything works, so both systems agree, and Anumaan marks it SEEN." |
| Chapter 2 · The camera goes dark (t ≈ 20 s) | Camera trust drops; the typical monitor often says "Room empty · trusting a dark camera" | "Lights off. The camera only sees noise. The typical system still believes it. Anumaan notices and stops trusting the camera." |
| **Pause 1** (t ≈ 34 s) | Room map plus comparison; dashed circle | "Camera's off now. The typical system: 'status unknown'. Anumaan is still tracking her from footsteps and sound. The dashed circle is an *estimate*, with an honest error margin." *(Optional: in Expert view, tick Ground truth to show the real position.)* → **Space** |
| Chapter 3 · A fall, with no camera (t ≈ 50 s) | Status line turns red: "Possible fall · estimated, not seen" | "She falls. The microphone hears the thud, the floor feels it, then everything goes still." |
| **Pause 2** (t ≈ 55 s) | Comparison: "Fall suspected" vs "**No alert**"; the family's phone | "Anumaan caught it with the camera off, and it's honest: *suspected*, so it asks someone to check. The typical system raised **no alert at all**. And this is the family's phone: 'Possible fall, estimated, we're calling her.'" → **Space** |
| Chapter 4 · Was I right? (t ≈ 64 s) | Camera back; the self-check card fills in; "Fall confirmed" | "The camera's back, but Anumaan doesn't trust it straight away. First it checks its own guesses." |
| **Pause 3** (t ≈ 76 s) | Self-check card and phone | "It guessed right in the dark: fall correct, position off by this much. It uses that to tune how confident it should be next time. The phone now says 'Fall confirmed, act now'. Notice the typical system only alerted when the camera came back, about 14 seconds late." → **Space** |
| Chapter 5 · Broken, but still sending (t ≈ 82–101 s) | Microphone NOISY, floor sensor FROZEN | "The trickiest failures are sensors that keep sending rubbish. A crackling microphone gets less say; a frozen floor sensor gets ignored." |
| **Pause 4** (t ≈ 101 s) | Sensors panel | "A normal system would believe these. Anumaan spots them." → **Space** |
| End (t ≈ 122 s) | **Scorecard** pops up: alert time, "14 s later", position error, 94/94 | Read the four numbers. Then click **See all the numbers**. |
| Evaluation tab | KPI tiles | "Across 98 test runs with sensors failing: 96% accuracy, all 94 falls caught. Even an AI trained for missing sensors catches 87 and raises about 31 false alarms an hour; Anumaan, about one every three hours. False alarms down from about 8.6 to 0.4 an hour." |
| **Chaos button** (Live monitor, after the story) | ⚡ Chaos breaks the camera plus 1–2 random sensors; 8 s later she falls | "Now you pick nothing, it's random. Camera and other sensors broken… she falls… *caught*, and the typical system missed it." Point at the 🔧 **Fix first** card: "And it tells the family which sensor to repair first, with the numbers." Press **⚡ Again** if a judge wants another go. |
| How it works tab | Diagram | "Five steps every half second: check each sensor, combine the trusted ones, fill in the missing ones, label every answer seen or estimated, and check its guesses when a sensor returns. Anumaan: it knows what it saw, and what it inferred." |

## Tips
- Chaos is genuinely random. About 1 run in 10 breaks the camera, microphone and floor sensor together, and then the fall is missed. Say so: "That's the one combination it can't cover, and look: the card says fix the floor sensor first, 1 in 20 → 20 in 20."
- The four automatic pauses are your talking points. You can also press **Pause** under the room map (or the P key) any time; speed is there too. In Free mode, **Summary** next to it recaps the session, and the family's phone shows who gets called if nobody responds (tap **I'm on it** to stop it).
- The position error and some labels vary slightly between runs (the simulation is random). The fall alert and the typical system's missed alert happen in every run.
- Export at 1080p. Keep it under about 3 minutes. Upload to YouTube (unlisted) or Google Drive with "anyone with the link can view".
