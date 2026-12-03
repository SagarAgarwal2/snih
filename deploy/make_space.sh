#!/usr/bin/env bash
# Builds dist/space/: a ready-to-upload Hugging Face Space (Docker SDK).
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist/space
mkdir -p dist/space
cp -R anumaan server web artifacts Dockerfile requirements.txt dist/space/
find dist/space -name "__pycache__" -type d -prune -exec rm -rf {} +
cat > dist/space/README.md <<'EOF'
---
title: Anumaan
emoji: 🛡️
colorFrom: green
colorTo: yellow
sdk: docker
app_port: 7860
pinned: false
short_description: Missing-sensor AI that knows what it saw vs. inferred
---

# Anumaan: missing-sensor intelligence

Live demo for SNH'26 · AI Track · SNH-AI-04 (SenseFusion).
Open the app and the guided demo starts automatically.
EOF
echo "Space ready in dist/space ($(du -sh dist/space | cut -f1))"
