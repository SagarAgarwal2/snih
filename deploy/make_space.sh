#!/usr/bin/env bash
# Builds dist/space/: a ready-to-upload Hugging Face Space.
#
# Uses the free Gradio SDK slot: Hugging Face runs `python app.py` and serves port 7860.
# app.py simply starts Anumaan's own FastAPI server there (no Gradio UI is used), so the
# dashboard is identical to the Docker build. Runtime needs only numpy (+ FastAPI/uvicorn,
# which the Gradio image already provides).
set -euo pipefail
cd "$(dirname "$0")/.."
GRADIO_VERSION="6.33.0"

rm -rf dist/space
mkdir -p dist/space
cp -R anumaan server web artifacts dist/space/
find dist/space -name "__pycache__" -type d -prune -exec rm -rf {} +
rm -f dist/space/anumaan/train.py dist/space/anumaan/benchmark.py   # training-only (need scikit-learn)

cat > dist/space/app.py <<'EOF'
"""Hugging Face Spaces entry point: serves the Anumaan dashboard + API on port 7860.

Free Gradio Spaces may run on ZeroGPU hardware, which stops any app that does not register a
@spaces.GPU function and report startup. Anumaan runs entirely on CPU (numpy), so we register a
placeholder that is never called and add the `spaces` middleware that sends the startup report.
On ordinary CPU hardware or locally, all of this is skipped.
"""
import os

try:  # import `spaces` first, before anything else (it must precede any CUDA-related import)
    import spaces
    from spaces.zero.lifecycle import zerogpu_mode_enabled
except Exception:
    spaces = None

import uvicorn

from server.app import app

if spaces is not None and zerogpu_mode_enabled():
    from spaces.zero.middleware import ZeroGPUMiddleware

    @spaces.GPU
    def _zerogpu_placeholder():
        return None

    app.add_middleware(ZeroGPUMiddleware)
    print("ZeroGPU hardware detected: placeholder GPU function registered (Anumaan itself runs on CPU)")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
EOF

cat > dist/space/requirements.txt <<'EOF'
numpy>=1.26,<3
fastapi
uvicorn[standard]
EOF

cat > dist/space/README.md <<EOF
---
title: Anumaan
emoji: 🛡️
colorFrom: green
colorTo: yellow
sdk: gradio
sdk_version: ${GRADIO_VERSION}
python_version: "3.11"
app_file: app.py
pinned: false
short_description: Missing-sensor AI that knows what it saw vs. inferred
---

# Anumaan: missing-sensor intelligence

Live demo for SNH'26 · AI Track · SNH-AI-04 (SenseFusion).
Open the app and the guided demo starts automatically.
EOF
echo "Space ready in dist/space ($(du -sh dist/space | cut -f1))"
