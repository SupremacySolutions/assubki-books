---
name: assubki-tiktok-video
description: Make and stage As-Subki TikTok adverts (HTML/SVG animation rendered with Playwright+ffmpeg from scripts/tiktok, optional ElevenLabs voiceover, upload in TikTok Studio via Claude in Chrome). Use when asked for a new As-Subki video.
---

# As-Subki TikTok videos

## Handover rule
Produce ONLY the compressed upload copy (<10 MB; Chrome upload limit). Do not render full-quality versions. Upload one video at a time in TikTok Studio, write caption + cover, then STOP: Mikail adds a nasheed/sound himself and presses Post. Only click Post when he has said so for that video ("post it"). Max 5 hashtags (TikTok keeps first 5). No music baked in unless asked.

## Accounts / browser (critical)
- Use the **As-Subki Chrome profile** (Claude in Chrome device `e3e619bd…`, TikTok handle `@subkibooks`). The other Chrome (`f95f1e03…`) holds Muslim High Street TikTok, ElevenLabs, Search Console. "Browser 1/2" labels swap between sessions: `list_connected_browsers` + `select_browser`, then verify the Studio post list is As-Subki's (`/tiktokstudio/content`, posts are book adverts) before uploading.
- **Before uploading, read the "A video you were editing wasn't saved" banner** on `/tiktokstudio/upload`: press Continue to see what it is (Continue is harmless). On 14 Dec 2026 it was a Muslim High Street video (`stick-eid.mp4`) staged in the As-Subki account by another project's session. Never post someone else's draft; uploading a new file throws the draft away, so ask Mikail first if it is not ours.
- TikTok personal (not business) account; sign-in by user then agent.

## What works (TikTok Studio analytics, 14 Dec 2026)
| Post | Views | Likes | Shares | Saves | Avg watch | New followers |
|---|---|---|---|---|---|---|
| **Full sets, priced plainly** (7 Dec, 31 s) | **787** | **42** | **6** | **14** | **6.25 s** | **22** |
| Students of knowledge + madaris (8 Dec, 27 s) | 363 | 23 | 2 | 5 | 5.06 s | 4 |
| Looking for Islamic books in the UK? (7 Dec, 37 s) | 283 | 11 | 2 | 5 | 3.76 s | 7 |
| Hifz 13-line Mushaf (9 Dec, 35 s) | 182 | 17 | 1 | 0 | 2.76 s | 0 |
| Where do our kitabs come from? (10 Dec, 32 s, Ali voiceover) | 130 | 12 | 1 | 0 | 6.25 s | 0 |

Why "Full sets" won: a **number question as the hook** ("What does a 31-volume set cost?") with a counter ticking up while spines slide in, then the **price slams in** with per-volume maths ("£90, under £3 a volume"); then a quick run of real sets, each with its real cover, a row of numbered spines, the Arabic title and "N volumes · £X". It gets saved and shared because it's reference value, and Hanafi fiqh is a searched topic. It had **no voiceover** (Mikail added music). Weakness shared by every post: most viewers leave at 0:01, and its first frame was nearly blank navy. **Put the headline and a visual on screen at frame 0.**

Follow-ups made from it (14 Dec 2026): `scripts/tiktok/dawrah-shelf` ("What does a full sharh of Bukhari cost?", one sharh per Dawrah book, 87-volume shelf, ends asking which sharh their ustadh recommended) and `scripts/tiktok/sets-under-35` ("Full sets for £35 or less", flip deck with price slam, grid, ends "Which one is going on your shelf?"). Third follow-up (15 Dec 2026): `scripts/tiktok/nahw-receipt` ("What do 6 Arabic grammar books cost?"): a different subject (Nahw/Sarf) and audience (Arabic learners) in a new format, a paper receipt that prints a line per book while the total counts up to £21, with the empty slip ("TOTAL £ ?") on screen from frame 0. Posted with the TikTok sound "Calm Humming" (Nasheed). Fourth (16 Dec 2026): `scripts/tiktok/seerah-receipt` ("What do 6 seerah books cost?", £37.20, English seerah for general readers and families, closing "Which one should everyone read first?"), same receipt scene and same sound. The receipt scene now lives in `shared/receipt.js` + `shared/receipt.css`; a new receipt video is just `books.json` (optional `line` for a short receipt label, `native`, `tag`) plus an `index.html` that sets `window.SCENE = { kicker, head(n), slip, question }`. Keep `slip` short (about 24 characters) or it wraps, and keep the question to two lines. Fifth (17 Dec 2026), the first motion-led one: `scripts/tiktok/sahabah-shelf` ("600 stories of the Sahabah. What do they cost?"). Six £2.50 "100 stories" books fly onto a bookcase on low arcs. Each landing squashes, puffs dust, dips the shelf and shakes the camera, while a counter races 100 to 600. Then the camera pushes in, £15 slams and £2.50 price tags stamp on in a wave. Each book then flies out and opens in 3D (the cover swings, pages riffle, the Arabic name shows on the page), and the books hop in a wave for the question. Frame 0 already has one book landing and one in the air. 17.9 s. Cover = the £15 + full shelf frame, uploaded as an image (Edit cover > Upload cover). Snapshot 16 Dec: Nahw receipt 150 views in a day, 5.34 s average watch; sets under £35 and Bukhari sharh 101 each after two days (5.08 s and 4.25 s). Check their numbers against the table above before planning the next one.

## Pipeline (durable source in `scripts/tiktok/`)
1. `cd scripts/tiktok && npm install` (own package: playwright-core + @fontsource fonts; uses the cached `~/Library/Caches/ms-playwright/chromium_headless_shell-*`, or `CHROME_PATH`).
2. A video is a folder with `books.json` (`slug`, `vols`, display `title`/`native`, extras) and `index.html` (scene: sets `window.DURATION`, `window.seek(t)`, `window.ready`; uses `/shared/kit.css` + `/shared/kit.js`: spines, word rise, stars, logo, easing).
3. `node fetch-data.mjs <dir>`: looks every slug up in live `https://assubkibooks.co.uk/catalogue.json`, checks the book page still says "N volumes" and shows the price, downloads the `?p=detail` cover, writes `<dir>/data.js`. Prices are never typed by hand. The catalogue JSON has no volume count; `vols` comes from the title/description and is checked against the page (above "On the same shelf", which lists other books).
4. Look before you render: `node render.mjs <dir> sheet 0.75` writes `preview/sheet.jpg` (time-stamped contact sheet); `node render.mjs <dir> preview 3.4 3.55` for single frames. Check transitions frame by frame.
5. `node render.mjs <dir> render out/<name>.mp4 [voice.mp3]` writes the upload copy straight away (H.264 crf19, maxrate 3 Mbit/s, AAC; silent track unless a voiceover is given). 20-25 s comes out at 4-6 MB. Then extract frames from the mp4 (`ffmpeg -vf fps=1.6,scale=216:384,tile=10x4`) and watch it again.
6. Voiceover (only when the concept needs it): ElevenLabs web UI in the other Chrome, voice "Ali - Warm, Confident, and Calm" (Eleven v4); pronounce book names correctly; sync scene times to `ffmpeg -af silencedetect`.
7. TikTok Studio: hidden file input -> `file_upload`; caption: select the contenteditable via JS, Delete, then type; cover via Edit cover (choose a frame with the hook headline and price visible).
8. Adding a TikTok sound in Studio (web uploader has one): after the upload, the right column under the phone preview has **Edit / Sounds / Text** buttons. Sounds opens a full editor: search box (Return to search), each result has a + button that lays the sound under the whole video; the right-hand Audio panel sets volume (dB) and fade in/out (we used -3 dB, 0.5 s in, 2 s out over our silent track). Press **Save** (top right) to go back to the post form; the preview still says "Original sound", which is normal, and reopening Sounds shows the sound on the timeline. The editor sometimes freezes Claude in Chrome clicks for ~30 s: wait and click again.
   - If the Claude in Chrome window is stuck small (resize_window has no effect; innerWidth 500), the Audio panel and Save button sit off-screen. Focus each input with JS (`input.focus(); input.select()`), then use computer `type` + Return. Click Save with JS (the visible button whose text is "Save"). Typing without a focused field sends the keys to the editor as shortcuts.
   - You cannot listen to a sound, and analysing the preview audio (spectrum, onsets) does not tell humming from instruments. If a brief needs a particular kind of sound (e.g. voice-only humming), ask Mikail to play the candidates and pick; prefer ones marked for commercial use (`is_commerce_music`). Humming candidates that suited us: "Calm Humming" (Nasheed), "Stillness - سكون - أهات بشرية" (Voice of the soul), "Hum of Peace" (Barakah Beats).

## Scene-building lessons
- Group each scene in a container and hide it with `display:none`, not `visibility:hidden`: a child set to `visibility:visible` shows through a hidden parent (scenes bled into each other).
- Change scenes with a **push** (old slides out left while the new slides in, same easing and time). Cross-fades of text in the same place look muddy, and fade-out-then-in leaves an empty frame.
- For a value that changes (price), switch it at the card-flip midpoint and slam the new one in (scale 1.45 -> 1 with back-ease). A rolling odometer reads as garbled in stills.
- Keep text between y≈150 and y≈1500 and away from the right edge below y≈900 (TikTok caption and buttons).
- ffmpeg here has no `drawtext`; stamp labels in the page instead.

## Content rules from feedback
Show total orders but not "how many reviewed orders"; show the reviews themselves. Slower card flips (≥0.7 s) and shorter videos (~20-25 s). Do not claim hierarchies or "best" without verifying accuracy (user asked "is it accurate?"), and don't state a book's language unless the listing says it. Prefer straightforward concepts (where our books come from, sets priced plainly, students of knowledge + madaris, hifz 13-line mushaf) over guess-the-price. End with a question that invites comments. Scratchpad folders get wiped: keep source in `scripts/tiktok/`.
