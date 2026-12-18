# As-Subki TikTok renderer

Deterministic HTML/SVG adverts rendered frame by frame (`window.seek(t)` → Playwright → ffmpeg).
How and why: `.claude/skills/assubki-tiktok-video/SKILL.md`.

```sh
cd scripts/tiktok && npm install
node fetch-data.mjs dawrah-shelf                         # live prices + covers -> data.js (checked against the book pages)
node render.mjs dawrah-shelf sheet 0.75                  # preview/sheet.jpg contact sheet
node render.mjs dawrah-shelf render out/dawrah-shelf.mp4 # TikTok upload copy (<10 MB)
```

Videos: `dawrah-shelf/` (hadith commentaries, Dec 2026), `sets-under-35/` (full sets £35 or less, Dec 2026).
Covers, `data.js`, previews and mp4s are rebuilt and gitignored.
