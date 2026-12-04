"""FastAPI server: serves the dashboard and streams a private live session per browser tab.

    uvicorn server.app:app --port 8000
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from anumaan import __version__
from anumaan.config import DT, FEATURES, MODALITIES, MODALITY_LABELS, ROOM_H_M, ROOM_W_M, STATE_LABELS, STATES, ZONES
from anumaan.models import ARTIFACT_DIR, ModelBundle
from anumaan.session import Session, guided_chapters, guided_events

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
MAX_SESSIONS = int(os.environ.get("MAX_SESSIONS", "40"))

app = FastAPI(title="Anumaan - Missing-Sensor Intelligence", version=__version__)
BUNDLE = ModelBundle.load()
_active = {"n": 0}


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


@app.get("/api/health")
def health():
    return {"ok": True, "version": __version__, "sessions": _active["n"]}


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


@app.get("/api/benchmark")
def benchmark():
    p = ARTIFACT_DIR / "benchmark.json"
    if not p.exists():
        return JSONResponse({"error": "benchmark not generated yet"}, status_code=404)
    return JSONResponse(json.loads(p.read_text()))


@app.get("/api/perf")
def perf():
    p = ARTIFACT_DIR / "perf.json"
    if not p.exists():
        return JSONResponse({"error": "perf not measured yet"}, status_code=404)
    return JSONResponse(json.loads(p.read_text()))


@app.websocket("/ws")
async def live(ws: WebSocket):
    await ws.accept()
    if _active["n"] >= MAX_SESSIONS:
        await ws.send_json({"error": "server busy, please retry in a minute"})
        await ws.close()
        return
    _active["n"] += 1
    session = Session(BUNDLE, mode=ws.query_params.get("mode", "guided"))
    state = {"speed": 1.0, "paused": False}

    async def reader():
        while True:
            msg = await ws.receive_json()
            t = msg.get("type")
            if t == "speed":
                state["speed"] = float(min(max(msg.get("value", 1.0), 0.25), 8.0))
            elif t == "pause":
                state["paused"] = bool(msg.get("value", not state["paused"]))
            else:
                session.command(msg)

    task = asyncio.create_task(reader())
    try:
        while not task.done():
            if not state["paused"] and session.hold is None:   # a guided "hold" waits for {"type": "continue"}
                frame = session.step()
                frame["speed"] = state["speed"]
                await ws.send_text(json.dumps(frame))
            await asyncio.sleep(DT / state["speed"])
        task.result()
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        task.cancel()
        _active["n"] -= 1


app.mount("/static", StaticFiles(directory=WEB), name="static")
