"""Behavioural tests for the Anumaan engine: the honesty contract, failure handling,
fall detection without the camera, recalibration, and the server API."""
import json

import numpy as np
import pytest

from anumaan.config import IDX, MODALITIES, S
from anumaan.engine import AnumaanEngine
from anumaan.models import ModelBundle
from anumaan.session import GUIDED_SCRIPT, Session
from anumaan.sim import simulate_episode


@pytest.fixture(scope="module")
def bundle():
    return ModelBundle.load()


def run(bundle, ep, use_health=True):
    eng = AnumaanEngine(bundle, use_health=use_health)
    frames = []
    for t in range(ep.T):
        packets = {m: (ep.obs[m][t] if ep.avail[m][t] else None) for m in MODALITIES}
        frames.append(eng.step(packets))
    return eng, frames


def test_posterior_is_a_distribution(bundle):
    ep = simulate_episode(11, 200)
    _, frames = run(bundle, ep)
    for f in frames:
        p = np.array(list(f["situation"]["probs"].values()))
        assert len(p) == S and np.all(p >= 0) and abs(p.sum() - 1) < 1e-3


def test_offline_sensor_is_never_presented_as_observed(bundle):
    ep = simulate_episode(12, 400, faults=[(100, 300, "camera", "offline"), (150, 250, "audio", "offline")])
    _, frames = run(bundle, ep)
    for t, f in enumerate(frames):
        for m in MODALITIES:
            if ep.mode[m][t] == "offline":
                assert f["sensors"][m]["status"] == "OFFLINE"
                assert f["sensors"][m]["provenance"] == "inferred"
                assert f["sensors"][m]["observed"] is None
                assert f["sensors"][m]["inferred"] is not None
        if ep.mode["camera"][t] == "offline":
            assert f["position"]["provenance"] == "inferred"


def test_frozen_sensor_rejected_within_two_ticks(bundle):
    ep = simulate_episode(13, 300, faults=[(100, 250, "vibration", "frozen")])
    _, frames = run(bundle, ep)
    observed_frozen = [t for t in range(100, 250) if frames[t]["sensors"]["vibration"]["provenance"] != "inferred"]
    # tick 100 is a genuine (first) reading; the repeat at 101 cannot yet be told apart from a coincidence
    assert all(t <= 101 for t in observed_frozen), observed_frozen
    assert frames[120]["sensors"]["vibration"]["status"] == "STUCK"


def test_noisy_sensor_is_downweighted_without_flapping(bundle):
    ep = simulate_episode(14, 400, faults=[(100, 350, "audio", "noisy")])
    _, frames = run(bundle, ep)
    statuses = [frames[t]["sensors"]["audio"]["status"] for t in range(115, 350)]
    assert statuses.count("DEGRADED") / len(statuses) > 0.95
    assert max(frames[t]["sensors"]["audio"]["trust"] for t in range(115, 350)) < 0.6


def test_fall_detected_while_camera_offline_and_labelled_inferred(bundle):
    ep = simulate_episode(15, 600, faults=[(100, 550, "camera", "offline")], forced_falls=[300])
    assert ep.falls, "simulation should contain a fall"
    _, frames = run(bundle, ep)
    fall_alerts = [a for f in frames for a in f["alerts"] if a["kind"] == "fall"]
    assert fall_alerts, "fall must be detected without the camera"
    first = fall_alerts[0]
    assert first["basis"] == "inferred"
    assert first["t"] - ep.falls[0] * 0.5 <= 10.0


def test_uncertainty_grows_with_outage_length(bundle):
    ep = simulate_episode(16, 700, faults=[(100, 650, "camera", "offline")], start="sitting")
    eng = AnumaanEngine(bundle)
    sig = []
    for t in range(ep.T):
        packets = {m: (ep.obs[m][t] if ep.avail[m][t] else None) for m in MODALITIES}
        eng.step(packets, emit=False)
        if eng.recon["camera"] is not None:
            sig.append(eng.recon["camera"][1][1:3].mean())
    assert np.mean(sig[400:500]) > np.mean(sig[:5])


def test_reconstruction_is_never_fed_back_as_evidence(bundle):
    """Garbage reconstructions must not change the fused belief (health off isolates fusion)."""
    ep = simulate_episode(17, 250, faults=[(50, 200, "camera", "offline")])
    eng_a, _ = run(bundle, ep, use_health=False)
    post_a = eng_a.post.copy()

    class Garbage(ModelBundle):
        pass
    bad = Garbage()
    bad.__dict__.update(bundle.__dict__)
    bad.reconstruct = lambda *a, **k: (np.random.rand(7 if a[0] == "camera" else 6)[: len(bundle.recon[a[0]][0].biases[-1])],
                                       np.ones(len(bundle.recon[a[0]][0].biases[-1])))
    eng_b, _ = run(bad, ep, use_health=False)
    assert np.allclose(post_a, eng_b.post)


def test_guided_story_end_to_end(bundle):
    sess = Session(bundle, seed=3, mode="guided")
    alerts, reports = [], []
    for _ in range(int(GUIDED_SCRIPT[-1][0] / 0.5) + 4):
        f = sess.step()
        json.dumps(f)  # every frame must be JSON-serialisable
        alerts += f["alerts"]
        reports += f["reports"]
    texts = [a["text"] for a in alerts]
    assert any(t.startswith("FALL SUSPECTED") for t in texts)
    assert any(t.startswith("FALL CONFIRMED") for t in texts)
    cam = [r for r in reports if r["modality"] == "camera"]
    assert cam and cam[0]["state_inferred"] == "fallen" and cam[0]["state_correct"]
    assert any("STUCK" in t for t in texts)
    assert any("Microphone DEGRADED" in t for t in texts)


def test_server_api_and_websocket():
    from fastapi.testclient import TestClient
    from server.app import app
    c = TestClient(app)
    assert c.get("/api/health").json()["ok"]
    cfg = c.get("/api/config").json()
    assert cfg["modalities"] == MODALITIES
    assert c.get("/").status_code == 200
    assert len(c.get("/api/sensor_value").json()["combos"]) == 16
    with c.websocket_connect("/ws?mode=free") as ws:
        f = ws.receive_json()
        assert "situation" in f and "sensors" in f and "truth" in f
        ws.send_json({"type": "fault", "modality": "camera", "mode": "offline"})
        for _ in range(3):
            f = ws.receive_json()
        assert f["faults"]["camera"] == "offline"


def test_losing_every_sensor_raises_one_coverage_alert_and_clears(bundle):
    s = Session(bundle, seed=3, mode="free")
    for _ in range(40):
        s.step()
    for m in MODALITIES:
        s.command({"type": "fault", "modality": m, "mode": "offline"})
    frames = [s.step() for _ in range(60)]
    cov = [a for f in frames for a in f["alerts"] if a["kind"] == "coverage"]
    assert len(cov) == 1 and cov[0]["level"] == "critical"
    assert frames[-1]["coverage"]["blind"] and frames[-1]["coverage"]["usable_sensors"] == 0
    assert frames[-1]["situation"]["basis"] == "inferred"
    assert "NO SENSOR COVERAGE" in frames[-1]["situation"]["explanation"]
    s.command({"type": "fault", "modality": "ambient", "mode": "ok"})
    frames = [s.step() for _ in range(10)]
    restored = [a for f in frames for a in f["alerts"] if a["kind"] == "coverage"]
    assert len(restored) == 1 and restored[0]["level"] == "ok"
    assert not frames[-1]["coverage"]["blind"]


def test_guided_holds_and_camera_only_comparison(bundle):
    """The story pauses at its key moments, and the live camera-only baseline misses the fall Anumaan catches."""
    s = Session(bundle, seed=3, mode="guided")
    holds, at_fall, ended = [], None, False
    for _ in range(int(GUIDED_SCRIPT[-1][0] / 0.5) + 4):
        f = s.step()
        if f.get("hold"):
            holds.append(f["t"])
            s.command({"type": "continue"})
            assert s.hold is None
        if f["t"] == 54.0:
            at_fall = f
        ended |= bool(f.get("story_end"))
    assert len(holds) == 4 and ended
    assert at_fall["fall_alert"]["active"] and at_fall["fall_alert"]["basis"] == "inferred"
    assert at_fall["baseline"]["available"] is False and at_fall["baseline"]["fall_alert"] is False
    assert at_fall["chapter"]["n"] == 3


def test_fix_first_ranks_by_falls_then_accuracy():
    from anumaan.sensor_value import fix_first, load_table
    table = {"reasons": {m: m for m in MODALITIES}, "combos": {
        "audio+vibration": {"falls_caught": 16, "falls": 20, "accuracy": 0.93},
        "audio": {"falls_caught": 20, "falls": 20, "accuracy": 0.94},
        "vibration": {"falls_caught": 20, "falls": 20, "accuracy": 0.95},
    }}
    ff = fix_first(table, ["audio", "vibration"])
    assert ff["falls_now"] == 16
    # both repairs restore 20/20; fixing the microphone leaves only the floor sensor broken (better accuracy)
    assert [r["modality"] for r in ff["ranked"]] == ["audio", "vibration"]
    assert ff["ranked"][0]["gain"] == 4
    assert fix_first(table, []) is None and fix_first(None, ["audio"]) is None
    # the shipped table covers every combination of broken sensors
    real = load_table()
    assert real is not None and len(real["combos"]) == 2 ** len(MODALITIES)
    worst = fix_first(real, ["camera", "audio", "vibration"])
    assert worst["ranked"][0]["falls_after"] > worst["falls_now"]


def test_chaos_breaks_sensors_then_reports_the_fall(bundle):
    s = Session(bundle, seed=3, mode="guided")
    for _ in range(10):
        s.step()
    s.command({"type": "chaos"})
    assert s.mode == "free"
    frames = [s.step() for _ in range(110)]
    first = frames[0]["chaos"]
    assert 2 <= len(first["broken"]) <= 3 and first["phase"] == "broken"
    assert all(first["broken"][m] != "ok" for m in first["broken"])
    results = [f["chaos"]["result"] for f in frames if f.get("chaos") and f["chaos"]["result"]]
    assert results, "chaos must report whether the fall was caught"
    r = results[-1]
    assert set(r) >= {"caught", "latency_s", "baseline_caught", "n_broken"}
    assert any(f["truth"]["state"] == "fallen" for f in frames)
    # sensors are restored and chaos ends on its own
    assert all(v == "ok" for v in frames[-1]["faults"].values())
    assert "chaos" not in frames[-1] and s.chaos is None
    # the fix-first advice appears while sensors are broken
    assert any(f["fix_first"] for f in frames if f.get("chaos") and f["chaos"]["phase"] == "result")
