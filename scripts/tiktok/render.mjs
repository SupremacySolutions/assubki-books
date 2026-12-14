// Deterministic TikTok renderer for As-Subki adverts.
//
//   node render.mjs <video-dir> preview 0 1.5 3 ...   -> <video-dir>/preview/t1.50.jpg
//   node render.mjs <video-dir> sheet [step]           -> <video-dir>/preview/sheet.jpg (contact sheet, default every 1s)
//   node render.mjs <video-dir> render [out.mp4] [voice.mp3]
//
// The scene (<video-dir>/index.html) must set window.DURATION, window.seek(t)
// and window.ready = true. `render` writes the TikTok upload copy directly:
// 1080x1920, 30fps, H.264 sized to stay under ~9 MB, AAC track (silent unless a
// voiceover is given; Mikail adds the nasheed/sound in TikTok). No full-quality
// master is made on purpose (see the skill).
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const [dirArg, mode = 'preview', ...rest] = process.argv.slice(2);
if (!dirArg) { console.error('usage: node render.mjs <video-dir> preview|sheet|render ...'); process.exit(2); }
const dir = path.resolve(dirArg);

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const shells = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse() : [];
  for (const s of shells) {
    const exe = path.join(cache, s, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error('No chromium headless shell found; set CHROME_PATH or run `npx playwright install chromium-headless-shell`.');
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const roots = { '/shared/': path.join(here, 'shared'), '/fonts/': path.join(here, 'node_modules', '@fontsource') };

const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  page.on('console', (m) => console.log('[page]', m.text()));
  page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
  await page.route('http://tt.local/**', (route) => {
    let p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (p === '/') p = '/index.html';
    const pre = Object.keys(roots).find((k) => p.startsWith(k));
    const base = pre ? roots[pre] : dir;
    const file = path.join(base, pre ? p.slice(pre.length) : p);
    if (!file.startsWith(base) || !fs.existsSync(file)) { console.error('404', p); return route.fulfill({ status: 404, body: 'not found' }); }
    route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://tt.local/');
  await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const dur = await page.evaluate(() => window.DURATION);
  const shot = async (t, opts) => { await page.evaluate((t) => window.seek(t), t); return page.screenshot({ type: 'jpeg', quality: 90, ...opts }); };

  if (mode === 'preview' || mode === 'sheet') {
    const pv = path.join(dir, 'preview'); fs.mkdirSync(pv, { recursive: true });
    const ts = mode === 'preview' ? rest.map(Number) : (() => { const step = Number(rest[0] || 1); const a = []; for (let t = 0; t < dur; t += step) a.push(+t.toFixed(3)); return a; })();
    const files = [];
    for (const t of ts) {
      const f = path.join(pv, `t${t.toFixed(2)}.jpg`);
      await page.evaluate((t) => window.seek(t), t);
      // ffmpeg here has no drawtext, so stamp the time on the frame itself (sheet only).
      if (mode === 'sheet') await page.evaluate((t) => { let s = document.getElementById('__t'); if (!s) { s = document.createElement('div'); s.id = '__t'; s.style.cssText = 'position:fixed;left:0;top:0;z-index:99;background:#000c;color:#ff0;font:700 64px monospace;padding:6px 14px'; document.body.append(s); } s.textContent = t.toFixed(2) + 's'; }, t);
      await page.screenshot({ path: f, type: 'jpeg', quality: 85 }); files.push(f);
    }
    if (mode === 'sheet') {
      const cols = 6, out = path.join(pv, 'sheet.jpg');
      const inputs = files.flatMap((f) => ['-i', f]);
      const tiles = files.map((_, i) => `[${i}:v]scale=270:480[v${i}]`).join(';');
      const layout = files.map((_, i) => `${(i % cols) * 270}_${Math.floor(i / cols) * 480}`).join('|');
      execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', `${tiles};${files.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${files.length}:layout=${layout}:fill=black`, '-q:v', '4', out]);
      console.log('wrote', out);
    } else console.log('wrote', ts.length, 'previews to', pv);
  } else if (mode === 'render') {
    const fps = 30;
    const out = path.resolve(rest[0] || path.join(dir, `${path.basename(dir)}.mp4`));
    const voice = rest[1] ? path.resolve(rest[1]) : null;
    // ~3.0 Mbit/s video keeps a 25 s clip near 9 MB, under the 10 MB Chrome upload limit.
    const audioIn = voice ? ['-i', voice] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100'];
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', ...audioIn,
      '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-maxrate', '3000k', '-bufsize', '6000k',
      '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(fps), '-c:a', 'aac', '-b:a', voice ? '128k' : '32k', '-af', 'apad',
      '-t', String(dur), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const n = Math.round(dur * fps), t0 = Date.now();
    for (let f = 0; f < n; f++) {
      const buf = await shot(f / fps, { quality: 94 });
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
      if (f % 150 === 0) console.log(`frame ${f}/${n} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    ff.stdin.end();
    const code = await new Promise((r) => ff.on('close', r));
    if (code !== 0) throw new Error(`ffmpeg exited ${code}`);
    const mb = fs.statSync(out).size / 1e6;
    console.log(`wrote ${out} (${mb.toFixed(2)} MB)`);
    if (mb >= 10) { console.error('Over 10 MB: lower -maxrate before uploading.'); process.exitCode = 1; }
  } else throw new Error(`unknown mode ${mode}`);
} finally {
  await browser.close();
}
