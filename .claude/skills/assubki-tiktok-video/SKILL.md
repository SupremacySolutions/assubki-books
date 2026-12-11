---
name: assubki-tiktok-video
description: Make and stage As-Subki TikTok adverts (HTML/SVG animation rendered with Playwright+ffmpeg, ElevenLabs voiceover, upload in TikTok Studio via Claude in Chrome). Use when asked for a new As-Subki video.
---

# As-Subki TikTok videos

## Handover rule
Produce ONLY the compressed upload copy (<10 MB; Chrome upload limit). Do not render full-quality versions. Upload one video at a time in TikTok Studio, write caption + cover, then STOP: Mikail adds a nasheed/sound himself and presses Post (he sometimes says "post it" - then click Post). Max 5 hashtags (TikTok keeps first 5). No music baked in unless asked.

## Accounts / browser (critical)
- Use the **As-Subki Chrome profile** (Claude in Chrome device e3e619bd earlier) for As-Subki TikTok. The other Chrome holds Muslim High Street TikTok, ElevenLabs, Search Console. "Browser 1/2" labels swap between sessions: `list_connected_browsers` + `select_browser`, then verify the Studio post list is As-Subki's before uploading. A wrong-account upload was caught once.
- TikTok personal (not business) account; sign-in by user then agent.

## Pipeline
1. Deterministic HTML/CSS/SVG scene with `window.seek(t)`, 1080x1920 navy theme, brand "As-Subki Books", assubkibooks.co.uk. Cover images from live site `?p=detail`.
2. Playwright-core with cached chromium headless shell, frames -> ffmpeg image2pipe 30fps, libx264 crf16 + AAC; compress for upload.
3. Voiceover: ElevenLabs web UI voice "Ali - Warm, Confident, and Calm" (Eleven v4), pronounce book names correctly; sync scenes using ffmpeg `silencedetect`.
4. TikTok Studio: hidden file input -> `file_upload`; caption: select contenteditable via JS, Delete, then type; cover via Edit cover.
5. A second Studio tab picks up the first's unsaved draft and Discard deletes it - one at a time.

## Content rules from feedback
Show total orders but not "how many reviewed orders"; show the reviews themselves. Slower card flips and shorter videos. Do not claim hierarchies without verifying accuracy (user asked "is it accurate?"). Prefer straightforward concepts (where our books come from, sets priced plainly, students of knowledge + madaris, hifz 13-line mushaf) over guess-the-price. Scratchpad folders get wiped: keep renderer source somewhere durable.
