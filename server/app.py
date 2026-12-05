"""FastAPI server: serves the dashboard and streams a private live session per browser tab.

    uvicorn server.app:app --port 8000

Monitoring
  /api/health    liveness + whether the result files match the loaded model
  /api/metrics   uptime, sessions, errors, tick timing and anonymous demo-usage counters
  logs           one JSON line per session start / end / rejected message / error
"""
from __future__ import annotations

import asyncio
import collections
import hashlib
import json
import logging
import math
import os
import time
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from anumaan import __version__
from anumaan.config import DT, FEATURES, MODALITIES, MODALITY_LABELS, ROOM_H_M, ROOM_W_M, STATE_LABELS, STATES, ZONES
from anumaan.models import ARTIFACT_DIR, ModelBundle
from anumaan.session import Session, guided_chapters, guided_events

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
MAX_SESSIONS = int(os.environ.get("MAX_SESSIONS", "40"))
MAX_PER_CLIENT = int(os.environ.get("MAX_PER_CLIENT", "4"))      # tabs one visitor may hold open at once
MSG_BURST, MSG_PER_S = 20, 8.0                                   # control messages: burst size, refill rate
MAX_MSG_BYTES = 2048

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("anumaan")


def jlog(event: str, **kw):
    log.info(json.dumps({"ts": round(time.time(), 3), "event": event, **kw}))


app = FastAPI(title="Anumaan - Missing-Sensor Intelligence", version=__version__)
BUNDLE = ModelBundle.load()
STARTED = time.time()
_active = {"n": 0}
_per_client: collections.Counter = collections.Counter()
METRICS = {"sessions_total": 0, "sessions_rejected": 0, "messages": 0, "messages_rejected": 0,
           "messages_rate_limited": 0, "errors": 0, "frames": 0}
USAGE: collections.Counter = collections.Counter()               # anonymous counts only: no ids, no IPs stored
_tick_ms: collections.deque = collections.deque(maxlen=2000)


# ------------------------------------------------------------------ result files must match the model
def _sha(path: Path) -> str:
    return hashlib.sha1(path.read_bytes()).hexdigest()[:12]


MODEL_SHA = _sha(ARTIFACT_DIR / "models.npz")


def _artifact_status() -> dict:
    out = {}
    for name in ("benchmark.json", "sensor_value.json", "perf.json"):
        p = ARTIFACT_DIR / name
        if not p.exists():
            out[name] = "missing"
            continue
        made_with = json.loads(p.read_text()).get("model_sha")
        out[name] = "fresh" if made_with == MODEL_SHA else ("stale" if made_with else "unknown")
    return out


ARTIFACTS = _artifact_status()
for _name, _state in ARTIFACTS.items():
    if _state != "fresh":
        jlog("artifact_not_fresh", file=_name, state=_state, model_sha=MODEL_SHA)


def _asset_version(name: str) -> str:
    return hashlib.sha1((WEB / name).read_bytes()).hexdigest()[:10]


@app.get("/")
def index():
    # Stamp the CSS/JS links with a content hash so a browser never pairs new HTML with an old cached script.
    html = (WEB / "index.html").read_text()
    for name in ("style.css", "app.js"):
        html = html.replace(f"/static/{name}\"", f"/static/{name}?v={_asset_version(name)}\"")
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
def health():
    return {"ok": True, "version": __version__, "sessions": _active["n"],
            "uptime_s": round(time.time() - STARTED), "model_sha": MODEL_SHA, "artifacts": ARTIFACTS,
            "results_match_model": all(v == "fresh" for v in ARTIFACTS.values())}


def _pct(values, q):
    if not values:
        return None
    s = sorted(values)
    return round(s[min(len(s) - 1, int(q * len(s)))], 3)


@app.get("/api/metrics")
def metrics():
    ticks = list(_tick_ms)
    return {"uptime_s": round(time.time() - STARTED), "sessions_active": _active["n"],
            "sessions_limit": MAX_SESSIONS, **METRICS,
            "tick_ms": {"p50": _pct(ticks, 0.5), "p95": _pct(ticks, 0.95), "max": _pct(ticks, 1.0),
                        "budget": DT * 1000, "samples": len(ticks)},
            "usage": dict(USAGE)}


@app.get("/api/config")
def config():
    return {
        "dt": DT, "states": STATES, "state_labels": STATE_LABELS,
        "modalities": MODALITIES, "modality_labels": MODALITY_LABELS, "features": FEATURES,
        "room": {"w_m": ROOM_W_M, "h_m": ROOM_H_M,
                 "zones": {k: [v[0] * ROOM_W_M, v[1] * ROOM_H_M] for k, v in ZONES.items()}},
        "guided": guided_events(),
        "chapters": guided_chapters(),
        "model": {"training": BUNDLE.meta.get("training"), "metrics": BUNDLE.meta.get("metrics")},
    }


def _artifact(name: str, missing: str):
    p = ARTIFACT_DIR / name
    if not p.exists():
        return JSONResponse({"error": missing}, status_code=404)
    return JSONResponse(json.loads(p.read_text()))


@app.get("/api/benchmark")
def benchmark():
    return _artifact("benchmark.json", "benchmark not generated yet")


@app.get("/api/sensor_value")
def sensor_value():
    return _artifact("sensor_value.json", "sensor value table not generated yet")


@app.get("/api/perf")
def perf():
    return _artifact("perf.json", "perf not measured yet")


# ------------------------------------------------------------------ live session
USAGE_EVENTS = {"opened_eval", "opened_how", "view_expert", "story_finished", "chaos_finished", "summary_opened"}


def _client_id(ws: WebSocket) -> str:
    fwd = ws.headers.get("x-forwarded-for")
    return fwd.split(",")[0].strip() if fwd else (ws.client.host if ws.client else "?")


def _parse(text: str):
    """A control message, or None if it is not a small JSON object with a string 'type'."""
    if len(text) > MAX_MSG_BYTES:
        return None
    try:
        msg = json.loads(text)
    except ValueError:
        return None
    if not isinstance(msg, dict) or not isinstance(msg.get("type"), str):
        return None
    return msg


def _number(v, lo, hi, default):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return default
    return float(min(max(v, lo), hi))


@app.websocket("/ws")
async def live(ws: WebSocket):
    await ws.accept()
    client = _client_id(ws)
    if _active["n"] >= MAX_SESSIONS or _per_client[client] >= MAX_PER_CLIENT:
        METRICS["sessions_rejected"] += 1
        reason = "server busy" if _active["n"] >= MAX_SESSIONS else "too many tabs"
        jlog("session_rejected", reason=reason, active=_active["n"])
        await ws.send_json({"error": "busy", "reason": reason, "retry_s": 20})
        await ws.close()
        return
    _active["n"] += 1
    _per_client[client] += 1
    METRICS["sessions_total"] += 1
    mode = ws.query_params.get("mode", "guided")
    session = Session(BUNDLE, mode=mode if mode in ("guided", "free") else "guided")
    state = {"speed": 1.0, "paused": False, "tokens": float(MSG_BURST), "refill": time.monotonic()}
    inbox: asyncio.Queue = asyncio.Queue(maxsize=64)
    started = time.time()
    jlog("session_start", mode=session.mode, active=_active["n"])

    def allow() -> bool:
        now = time.monotonic()
        state["tokens"] = min(MSG_BURST, state["tokens"] + (now - state["refill"]) * MSG_PER_S)
        state["refill"] = now
        if state["tokens"] < 1:
            return False
        state["tokens"] -= 1
        return True

    async def reader():
        while True:
            raw = await ws.receive()
            if raw["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(raw.get("code", 1000))
            text = raw.get("text") or ""
            METRICS["messages"] += 1
            if not allow():
                METRICS["messages_rate_limited"] += 1
                continue
            msg = _parse(text)
            if msg is None:
                METRICS["messages_rejected"] += 1
                jlog("message_rejected", why="not a JSON object with a type")
                continue
            t = msg["type"]
            if t == "speed":
                state["speed"] = _number(msg.get("value"), 0.25, 8.0, state["speed"])
            elif t == "pause":
                v = msg.get("value")
                state["paused"] = v if isinstance(v, bool) else not state["paused"]
            elif t == "seen":
                if msg.get("what") in USAGE_EVENTS:
                    USAGE[msg["what"]] += 1
            elif not inbox.full():
                inbox.put_nowait(msg)          # applied by the loop below, between ticks, never mid-step

    task = asyncio.create_task(reader())
    try:
        while not task.done():
            while not inbox.empty():
                msg = inbox.get_nowait()
                if session.command(msg):
                    if msg["type"] in ("chaos", "guided", "free", "fault"):
                        USAGE[f"cmd_{msg['type']}"] += 1
                else:
                    METRICS["messages_rejected"] += 1
                    jlog("message_rejected", why="unknown command", type=msg.get("type"))
            if not state["paused"] and session.hold is None:   # a guided "hold" waits for {"type": "continue"}
                t0 = time.perf_counter()
                frame = await asyncio.to_thread(session.step)   # numpy work off the event loop
                _tick_ms.append((time.perf_counter() - t0) * 1000)
                frame["speed"] = state["speed"]
                await ws.send_text(json.dumps(frame))
                METRICS["frames"] += 1
            await asyncio.sleep(DT / state["speed"])
        task.result()
    except (WebSocketDisconnect, RuntimeError):
        pass
    except Exception as e:                       # never let one session's bug take the process down quietly
        METRICS["errors"] += 1
        jlog("session_error", error=type(e).__name__, detail=str(e)[:200])
    finally:
        task.cancel()
        _active["n"] -= 1
        _per_client[client] -= 1
        if _per_client[client] <= 0:
            del _per_client[client]
        jlog("session_end", seconds=round(time.time() - started, 1), frames=session.frames, active=_active["n"])


app.mount("/static", StaticFiles(directory=WEB), name="static")
