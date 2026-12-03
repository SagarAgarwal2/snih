FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY anumaan ./anumaan
COPY server ./server
COPY web ./web
COPY artifacts ./artifacts

# Trained weights are committed; retrain only if they are missing (~2 min on CPU).
RUN test -f artifacts/models.npz || python -m anumaan.train

EXPOSE 7860
CMD ["sh", "-c", "uvicorn server.app:app --host 0.0.0.0 --port ${PORT:-7860}"]
