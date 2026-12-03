# Publish: GitHub repo + live demo

## 1. GitHub (about 10 min)
1. On github.com, click **New repository**, name it `anumaan`, choose **Public**, and **don't** add a README.
2. In a terminal:

```bash
cd /Users/apple/snih
git init -b main
git add .
git commit -m "Anumaan: missing-sensor intelligence (SNH'26 AI-04)"
git remote add origin https://github.com/<your-username>/anumaan.git
git push -u origin main
```

If asked for a password, use a GitHub personal access token (Settings → Developer settings → Tokens), or sign in through GitHub Desktop.

## 2. Live demo on Hugging Face Spaces (about 15 min, free)
Docker Spaces are paid on new accounts, so the demo uses the free **Gradio** SDK slot. Hugging Face runs `python app.py`, which starts Anumaan's own FastAPI server on port 7860. The dashboard is identical; no Gradio interface is used.

1. Create an account at huggingface.co and verify your email.
2. **New → Space**: name `anumaan`, SDK **Gradio**, template **Blank**, hardware **CPU basic (free)**, visibility **Public**.
3. Build the upload folder:

```bash
bash deploy/make_space.sh
```

4. In the Space, go to **Files → Add file → Upload files**, drag in **everything inside** `dist/space/` (the `anumaan`, `server`, `web`, `artifacts` folders plus `app.py`, `requirements.txt` and `README.md`), then commit. Our `README.md` replaces the generated one; it holds the Space settings.
5. Wait for the build (2–4 min). The Space shows "Running" and the guided demo starts automatically.
6. Open the link in a **private/incognito window** and on your phone to confirm evaluators can reach it. The direct full-screen link is `https://<username>-anumaan.hf.space`.

> If the Space shows **Building on Zero** (ZeroGPU hardware), that is fine: `app.py` registers a placeholder GPU function and sends the startup report ZeroGPU requires. Anumaan itself runs on CPU.

> A free Space sleeps after a long idle period and wakes on the next visit (about 30 s). Open it yourself on the morning of judging.

**Fallback host:** Render.com free web service → New → Web Service → connect the GitHub repo → it detects the `Dockerfile` (port 7860). It sleeps after 15 min idle (about 50 s cold start).

## 3. Before you submit
- Paste the GitHub and Space links into `README.md` (top) and `docs/SUBMISSION.md`, then commit and push again.
- Check that the repo is public and the Space is public.
- Keep a zip of the project and the video file as a backup.
