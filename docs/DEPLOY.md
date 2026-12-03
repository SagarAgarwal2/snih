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
1. Create an account at huggingface.co, then **New → Space**: name `anumaan`, SDK **Docker**, template **Blank**, hardware **CPU basic (free)**, visibility **Public**.
2. Build the upload folder:

```bash
bash deploy/make_space.sh
```

3. In the Space, go to **Files → Add file → Upload files**, drag in **everything inside** `dist/space/` (including the `anumaan`, `server`, `web`, `artifacts` folders, the `Dockerfile` and `README.md`), then commit.
4. Wait for the build (2–4 min). The Space shows "Running" and the guided demo starts automatically.
5. Open the link in a **private/incognito window** and on your phone to confirm evaluators can reach it.

> A free Space sleeps after a long idle period and wakes on the next visit (about 30 s). Open it yourself on the morning of judging.

## 3. Before you submit
- Paste the GitHub and Space links into `README.md` (top) and `docs/SUBMISSION.md`, then commit and push again.
- Check that the repo is public and the Space is public.
- Keep a zip of the project and the video file as a backup.
