// feishu_sms_login.mjs — end-to-end SMS login on Feishu-ATS-style pages
// whose "get code" button is gated by a ByteDance verifyCenter "whirl"
// (dual-disc rotate) captcha.
//
// What it does, in ONE browser session (the "code sent" state is bound to
// the page session — never restart the browser between send and submit):
//   1. open TARGET_URL, switch the phone country code to +86, fill PHONE,
//      force-click the privacy checkbox;
//   2. click "get code"; when the whirl captcha appears, intercept the two
//      ORIGINAL disc images from network responses and estimate the angle
//      with src/whirl_angle.py (boundary-annulus scan + NCC + tenon);
//   3. spend challenge image #1 on a calibration drag (measure the discs'
//      counter-rotation rate), then solve the next image with a STEPPED
//      drag (12 px steps with pauses, no overshoot — fast ease drags with
//      overshoot/pull-back get rejected by behaviour scoring even when the
//      angle is right), verifying the live CSS angle once before release;
//   4. poll CODE_API_URL for the fresh SMS code and submit it in the same
//      session.
//
// Stop-loss: at most 3 challenge images, at most 3 drags per image.
//
// Required env:  TARGET_URL, PHONE, CODE_API_URL
// Optional env:  CODE_API_TOKEN   appended as ?token=... to CODE_API_URL
//                PROFILE_DIR      persistent browser profile (default ./profile)
//                PROXY_SERVER     e.g. http://127.0.0.1:8080 (if your network
//                                 needs a proxy; the browser just uses it as-is)
//                PYTHON_BIN       python with numpy/opencv (default python3)
//                WHIRL_RATE       skip calibration and use this relative
//                                 deg/px rate (verifyCenter default: 1.324)
//
// CODE_API_URL contract: GET returns JSON describing the latest SMS, with
// the 6-digit code in a `code`-ish field and a unix timestamp in an exact
// `ts` field (seconds or ms). Freshness is judged by `ts` first and by
// "payload changed vs the pre-send baseline" as a fallback. Point it at
// your own SMS-forwarding endpoint; see README "Configuration".
//
// This example logs into YOUR OWN account on a page YOU are authorised to
// use. It never submits applications/forms beyond the login itself.
import { chromium } from 'patchright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TARGET_URL = process.env.TARGET_URL;
const PHONE = process.env.PHONE;
const CODE_API_URL = process.env.CODE_API_URL;
const CODE_API_TOKEN = process.env.CODE_API_TOKEN || '';
const PROFILE_DIR = process.env.PROFILE_DIR || './profile';
const PROXY_SERVER = process.env.PROXY_SERVER || '';
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const FIXED_RATE = process.env.WHIRL_RATE ? parseFloat(process.env.WHIRL_RATE) : null;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ESTIMATOR = path.join(HERE, '..', 'src', 'whirl_angle.py');

const MAX_IMAGES = 3;
const MAX_DRAGS_PER_IMAGE = 3;

if (!TARGET_URL || !PHONE || !CODE_API_URL) {
  console.error('Missing env: TARGET_URL, PHONE and CODE_API_URL are required.');
  process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function rec(ev) { console.log(JSON.stringify({ t: new Date().toISOString(), ...ev })); }

// ---------------------------------------------------------------- SMS API
function smsUrl() {
  if (!CODE_API_TOKEN) return CODE_API_URL;
  return CODE_API_URL + (CODE_API_URL.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(CODE_API_TOKEN);
}
async function fetchSmsRaw() {
  try {
    const resp = await fetch(smsUrl(), { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return null;
    const j = await resp.json().catch(() => null);
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}
// Extract a fresh code from the latest-SMS payload. Freshness: prefer the
// exact `ts` key (a loose /time/ match once matched the wrong field and a
// real code was discarded as "stale"); fall back to baseline diff.
function extractSms(j, baselineRaw, sendEpoch) {
  if (!j) return null;
  const flat = [];
  (function walk(o, p) {
    if (o && typeof o === 'object') { for (const k of Object.keys(o)) walk(o[k], p + '.' + k); }
    else flat.push([p, o]);
  })(j, '');
  const get = (re) => { const f = flat.find(([p]) => re.test(p)); return f ? f[1] : undefined; };
  let code = get(/code|验证码/i);
  if (!code) {
    const m = JSON.stringify(j).match(/(?<!\d)(\d{6})(?!\d)/);
    if (m) code = m[1];
  }
  const parseTs = (v) => {
    if (typeof v === 'number' && v > 1e9) return v > 1e12 ? Math.floor(v / 1000) : v;
    if (typeof v === 'string') { const p = Date.parse(v); if (!isNaN(p) && p > 1e12) return Math.floor(p / 1000); }
    return 0;
  };
  const tsField = flat.find(([p]) => /\.ts$/.test(p));
  const timeField = flat.find(([p]) => /\.(time|date|timestamp)$/i.test(p));
  const ts = Math.max(tsField ? parseTs(tsField[1]) : 0, timeField ? parseTs(timeField[1]) : 0);
  const changed = baselineRaw ? JSON.stringify(j) !== baselineRaw : false;
  const fresh = (ts && ts >= sendEpoch - 30) || changed;
  return { code: code ? String(code) : '', fresh, ts };
}

// ---------------------------------------------------------------- browser
const launchOpts = {
  headless: true,
  ignoreHTTPSErrors: true,
  viewport: { width: 1280, height: 800 },
  locale: 'zh-CN',
  args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
};
if (PROXY_SERVER) launchOpts.proxy = { server: PROXY_SERVER };
const ctx = await chromium.launchPersistentContext(PROFILE_DIR, launchOpts);
const page = ctx.pages()[0] || await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});

async function cdpClick(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await sleep(90 + Math.random() * 120);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(70 + Math.random() * 90);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(300);
}
async function pageText() {
  return await page.evaluate(() => (document.body ? document.body.innerText : '').replace(/\s+/g, ' ')).catch(() => '');
}

// ------------------------------------------------------- captcha discovery
// The captcha lives in an iframe; element coordinates from frame.evaluate
// are FRAME-LOCAL and must be shifted by the iframe's page offset, or every
// CDP drag lands on empty page (a full evening was lost to this once).
async function discoverCaptcha() {
  for (const frame of page.frames()) {
    const info = await frame.evaluate(() => {
      const vis = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
      };
      const box = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      // anchor: the modal's close button (its class contains "captcha");
      // do NOT search "deepest element containing 'captcha'" — that locks
      // onto the close button itself. Climb from the anchor to the modal
      // root that contains both images and the drag track.
      let anchor = document.querySelector('[class*="captcha_verify_bar--close"], [class*="vc-captcha-close"]');
      if (!anchor || !vis(anchor)) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          if (/拖动滑块|拖动左侧滑块|完成拼图|完成验证/.test(n.textContent || '')) { anchor = n.parentElement; break; }
        }
      }
      if (!anchor) return null;
      let root = null, el = anchor;
      for (let i = 0; i < 10 && el; i++) {
        const r = el.getBoundingClientRect();
        if (r.width >= 280 && r.width <= 640 && r.height >= 260 && r.height <= 640 && el.querySelector('img, canvas')) { root = el; break; }
        if (r.width > 700 || r.height > 700) break;
        el = el.parentElement;
      }
      if (!root) return null;
      const imgs = [...root.querySelectorAll('img')].filter(vis).map(el => ({
        box: box(el), src: (el.currentSrc || el.src || '').slice(0, 160),
        natural: { w: el.naturalWidth, h: el.naturalHeight },
        cls: (el.className || '').toString().slice(0, 80),
        loaded: el.complete && el.naturalWidth > 0,
      }));
      let track = null;
      const all = [...root.querySelectorAll('*')].filter(vis);
      for (const cand of all) {
        const r = cand.getBoundingClientRect();
        if (r.width >= 240 && r.height >= 24 && r.height <= 64 && /拖动|滑块/.test(cand.innerText || '') && cand.querySelectorAll('img,canvas').length === 0) {
          if (!track || r.width < track.width) track = { box: box(cand) };
        }
      }
      let handles = all.filter(e => {
        const c = (e.className || '').toString();
        return /drag|slide|slider|handle|bar--btn|scroll-btn/i.test(c) && !/close/i.test(c);
      }).map(e => ({ box: box(e), cls: (e.className || '').toString().slice(0, 100) }))
        .filter(h => h.box.width >= 20 && h.box.width <= 170 && h.box.height >= 16 && h.box.height <= 90);
      if (track) {
        const inTrack = h => {
          const cx = h.box.x + h.box.width / 2, cy = h.box.y + h.box.height / 2;
          return cx >= track.box.x - 8 && cx <= track.box.x + track.box.width * 0.45 &&
                 cy >= track.box.y - 10 && cy <= track.box.y + track.box.height + 10;
        };
        const inside = handles.filter(inTrack);
        if (inside.length) handles = inside;
        handles.sort((a, b) => a.box.x - b.box.x);
      }
      const roundImg = imgs.find(im => Math.abs(im.box.width - im.box.height) < 14 && im.box.width >= 130);
      const kind = roundImg ? 'rotate' : (imgs.length >= 2 ? 'puzzle' : (handles.length ? 'slider' : 'unknown'));
      return { rootBox: box(root), rootText: (root.innerText || '').replace(/\s+/g, ' ').slice(0, 240), imgs, handles, track, kind };
    }).catch(() => null);
    if (info) {
      let ox = 0, oy = 0;
      if (frame !== page.mainFrame()) {
        try {
          const fe = await frame.frameElement();
          const bb = fe ? await fe.boundingBox() : null;
          if (bb) { ox = bb.x; oy = bb.y; }
        } catch {}
      }
      const sh = b => b ? { ...b, x: b.x + ox, y: b.y + oy } : b;
      info.rootBox = sh(info.rootBox);
      if (info.track) info.track = { ...info.track, box: sh(info.track.box) };
      info.handles = (info.handles || []).map(h => ({ ...h, box: sh(h.box) }));
      info.imgs = (info.imgs || []).map(i => ({ ...i, box: sh(i.box) }));
      return { frame, ...info };
    }
  }
  return null;
}

// ------------------------------------------- image capture (originals only)
// Screenshot cropping composites both discs and matches against itself —
// always estimate from the ORIGINAL image bytes intercepted off the wire.
const imgBodies = [];
page.on('response', (resp) => {
  const ct = (resp.headers()['content-type'] || '');
  if (ct.startsWith('image/') && /captcha|verify|byteimg|tos-cn/i.test(resp.url())) {
    resp.body().then(b => { if (b && b.length > 3000) imgBodies.push({ url: resp.url(), body: b }); }).catch(() => {});
  }
});
async function captureImages(cap, imgIdx) {
  const sorted = [...cap.imgs].filter(i => i.box.width >= 90).sort((a, b) => b.box.width - a.box.width);
  if (!sorted.length) return null;
  const outerImg = sorted[0];
  const innerImg = sorted.find(i => i !== outerImg && i.box.width < outerImg.box.width * 0.92) || null;
  if (!innerImg) return null;
  const geo = {
    innerDispW: innerImg.box.width, outerDispW: outerImg.box.width,
    offX: (innerImg.box.x + innerImg.box.width / 2) - (outerImg.box.x + outerImg.box.width / 2),
    offY: (innerImg.box.y + innerImg.box.height / 2) - (outerImg.box.y + outerImg.box.height / 2),
  };
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'whirl-'));
  const innerPath = path.join(dir, 'inner.png');
  const outerPath = path.join(dir, 'outer.png');
  const matchBody = (src) => src && imgBodies.filter(b => b.url.startsWith(src.slice(0, 100))).pop();
  const bo = matchBody(outerImg.src); const bi = matchBody(innerImg.src);
  if (bo) fs.writeFileSync(outerPath, bo.body);
  if (bi) fs.writeFileSync(innerPath, bi.body);
  if (!bo || !bi) { // fallback: download the DOM image URLs directly
    const dl = async (src, p) => {
      try {
        const r = await fetch(src, { signal: AbortSignal.timeout(20000) });
        if (r.ok) fs.writeFileSync(p, Buffer.from(await r.arrayBuffer()));
      } catch {}
    };
    if (!bo) await dl(outerImg.src, outerPath);
    if (!bi) await dl(innerImg.src, innerPath);
  }
  const ok = fs.existsSync(innerPath) && fs.existsSync(outerPath) &&
             fs.statSync(innerPath).size > 3000 && fs.statSync(outerPath).size > 3000;
  return ok ? { innerPath, outerPath, geo } : null;
}
function runEstimator(capImgs, rate) {
  const args = [ESTIMATOR, capImgs.innerPath, capImgs.outerPath,
    capImgs.geo.innerDispW.toFixed(1), capImgs.geo.outerDispW.toFixed(1),
    capImgs.geo.offX.toFixed(1), capImgs.geo.offY.toFixed(1), String(rate || 1.324)];
  try {
    const out = execFileSync(PYTHON_BIN, args, { encoding: 'utf8', timeout: 120000 });
    return JSON.parse(out.trim().split('\n').pop());
  } catch (e) { return { error: String(e && e.message || e).slice(0, 200) }; }
}

// ---------------------------------------------------------------- drags
async function readRotateAll(frame) {
  return await frame.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('img, canvas, div, span')) {
      const r = el.getBoundingClientRect();
      if (r.width < 50 || r.height < 50) continue;
      const cs = getComputedStyle(el);
      let ang = null;
      const mr = /rotate\((-?[\d.]+)deg\)/.exec(cs.transform || '') || /^(-?[\d.]+)deg$/.exec((cs.rotate || '').trim());
      if (mr) ang = parseFloat(mr[1]);
      else {
        const m = /matrix\(([^)]+)\)/.exec(cs.transform || '');
        if (m) { const p = m[1].split(',').map(Number); if (p.length >= 4) ang = Math.atan2(p[1], p[0]) * 180 / Math.PI; }
      }
      if (ang !== null && Math.abs(ang) > 0.05) out.push({ angle: +ang.toFixed(2), cls: (el.className || '').toString().slice(0, 60), w: Math.round(r.width) });
    }
    out.sort((a, b) => b.w - a.w);
    return out.slice(0, 6);
  }).catch(() => []);
}

// Calibration: drag in 12 px steps, sampling the discs' live CSS angles at
// each stop; fit angle = base + rate*px per disc. The discs counter-rotate,
// so the relative rate is rateInner - rateOuter (verifyCenter: +0.662 and
// -0.662 -> 1.324 deg/px). Release at the end: this image is spent as a
// probe, the solve happens on the next challenge image.
async function calibrationDrag(cap) {
  const handle = cap.handles && cap.handles[0];
  if (!handle) return null;
  const startX = handle.box.x + handle.box.width / 2;
  const startY = handle.box.y + handle.box.height / 2;
  const samples = [];
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX + 20, y: startY + 9, button: 'none' });
  await sleep(140);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: startY, button: 'none' });
  await sleep(90);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1 });
  await sleep(200);
  samples.push({ px: 0, readings: await readRotateAll(cap.frame) });
  const STEP = 12, NSTEPS = 6;
  for (let s = 1; s <= NSTEPS; s++) {
    const targetPx = s * STEP;
    for (let i = 1; i <= 5; i++) {
      const x = startX + (targetPx - STEP) + STEP * (i / 5);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: startY + (Math.random() * 2 - 1), button: 'left' });
      await sleep(36);
    }
    await sleep(320);
    samples.push({ px: targetPx, readings: await readRotateAll(cap.frame) });
  }
  await sleep(300);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: startX + NSTEPS * STEP, y: startY, button: 'left', clickCount: 1 });
  // fit per class
  const byCls = {};
  for (const s of samples) for (const r of s.readings) (byCls[r.cls] = byCls[r.cls] || []).push({ px: s.px, angle: r.angle });
  const fits = {};
  for (const cls of Object.keys(byCls)) {
    const pts = byCls[cls].sort((a, b) => a.px - b.px);
    if (pts.length < 3) continue;
    const unwrapped = [pts[0].angle];
    for (let i = 1; i < pts.length; i++) {
      let a = pts[i].angle;
      while (a - unwrapped[i - 1] > 180) a -= 360;
      while (a - unwrapped[i - 1] < -180) a += 360;
      unwrapped.push(a);
    }
    if (Math.abs(unwrapped[unwrapped.length - 1] - unwrapped[0]) < 8) continue;
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p.px, 0) / n;
    const my = unwrapped.reduce((s, a) => s + a, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) { num += (pts[i].px - mx) * (unwrapped[i] - my); den += (pts[i].px - mx) ** 2; }
    if (!den) continue;
    const f = { rate: +(num / den).toFixed(3) };
    if (/inner/.test(cls)) fits.inner = f;
    else if (/outer/.test(cls)) fits.outer = f;
  }
  if (!fits.inner) return null;
  const rateRel = fits.outer ? +(fits.inner.rate - fits.outer.rate).toFixed(3) : +(2 * fits.inner.rate).toFixed(3);
  return { rateRel, rateInner: fits.inner.rate, rateOuter: fits.outer ? fits.outer.rate : null };
}

// Solving drag: STEPPED (12 px steps with pauses, no overshoot/pull-back),
// one verification read at the target, at most one small nudge, then hold
// briefly and release.
async function steppedDragVerify(cap, targetPx, targetCssDeg, rateRel) {
  const handle = cap.handles && cap.handles[0];
  if (!handle) return { ok: false };
  const startX = handle.box.x + handle.box.width / 2;
  const startY = handle.box.y + handle.box.height / 2;
  const t0 = Date.now();
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX + 22, y: startY + 10, button: 'none' });
  await sleep(130 + Math.random() * 120);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: startY, button: 'none' });
  await sleep(80 + Math.random() * 90);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1 });
  await sleep(180 + Math.random() * 120);
  const STEP = 12;
  let cur = 0;
  while (cur < targetPx) {
    const nxt = Math.min(targetPx, cur + STEP);
    for (let i = 1; i <= 5; i++) {
      const x = startX + cur + (nxt - cur) * (i / 5);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: startY + (Math.random() * 2 - 1), button: 'left' });
      await sleep(34);
    }
    cur = nxt;
    if (cur < targetPx) await sleep(230 + Math.random() * 170);
  }
  await sleep(350);
  const reads = await readRotateAll(cap.frame);
  const ri = reads.find(r => /inner/.test(r.cls));
  const ro = reads.find(r => /outer/.test(r.cls));
  let rel = null, nudgedPx = 0;
  if (ri && ro) {
    rel = ((ri.angle - ro.angle) % 360 + 360) % 360;
    const diff = ((targetCssDeg - rel) % 360 + 540) % 360 - 180;
    if (Math.abs(diff) > 3 && Math.abs(diff) < 120) {
      nudgedPx = diff / rateRel;
      const fromX = startX + cur;
      for (let i = 1; i <= 4; i++) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromX + nudgedPx * (i / 4), y: startY + (Math.random() * 1.6 - 0.8), button: 'left' });
        await sleep(40);
      }
      cur += nudgedPx;
      await sleep(300);
    }
  }
  await sleep(550 + Math.random() * 250);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: startX + cur, y: startY, button: 'left', clickCount: 1 });
  return { ok: true, dragMs: Date.now() - t0, relAtTarget: rel, nudgedPx: +nudgedPx.toFixed(1) };
}

function pxForDelta(deltaCssDeg, rate, travel) {
  const opts = [];
  for (let k = -2; k <= 3; k++) {
    const px = (deltaCssDeg + 360 * k) / rate;
    if (px >= 4 && px <= travel) opts.push(px);
  }
  opts.sort((a, b) => a - b);
  return opts.length ? opts[0] : null;
}

async function codeSentCheck() {
  const t = await pageText();
  const cd = t.match(/(\d{1,3})\s*s\s*后|(\d{1,3})\s*秒后|重新发送|重新获取|已发送/);
  return { sent: !!cd, snippet: cd ? cd[0] : '' };
}

// ------------------------------------------------------------------- main
try {
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => rec({ ev: 'navError', message: String(e && e.message || e) }));

  // wait for the login panel (Feishu ATS SPAs can take a while)
  let phoneInput = null;
  const panelDeadline = Date.now() + 150000;
  while (Date.now() < panelDeadline) {
    const loc = page.locator('input[placeholder*="手机"]').first();
    if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) { phoneInput = loc; break; }
    await sleep(3000);
  }
  if (!phoneInput) throw new Error('login panel did not appear');
  rec({ ev: 'panelReady', url: page.url() });

  // country code: the panel pre-selects by exit-IP geography (often +44);
  // it must be +86 before sending, and the check must be scoped to the
  // phone row (the page nav may contain a stray "+86" false positive).
  async function currentCode() {
    return await page.evaluate(() => {
      const inp = document.querySelector('input[placeholder*="手机"]');
      if (!inp) return '';
      let row = inp;
      for (let i = 0; i < 4 && row.parentElement; i++) row = row.parentElement;
      const m = (row.innerText || '').match(/\+\d{1,4}/);
      return m ? m[0] : '';
    }).catch(() => '');
  }
  let cc = await currentCode();
  if (cc !== '+86') {
    const geo = await page.evaluate(() => {
      const inp = document.querySelector('input[placeholder*="手机"]');
      if (!inp) return null;
      const ir = inp.getBoundingClientRect();
      let row = inp;
      for (let i = 0; i < 5 && row.parentElement; i++) {
        row = row.parentElement;
        const r = row.getBoundingClientRect();
        if (r.height >= 30 && r.height <= 60 && r.width > ir.width + 40) break;
      }
      const rr = row.getBoundingClientRect();
      return { cx: rr.x + (ir.x - rr.x) / 2, cy: rr.y + rr.height / 2 };
    });
    if (geo) await cdpClick(geo.cx, geo.cy);
    await sleep(1800);
    const dump = await page.evaluate(() => {
      const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
      return [...document.querySelectorAll('*')]
        .filter(el => vis(el) && /中国大陆/.test(el.textContent || ''))
        .map(el => { const r = el.getBoundingClientRect(); return { text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 44), x: r.x, y: r.y, w: r.width, h: r.height }; })
        .sort((a, b) => a.w * a.h - b.w * b.h).slice(0, 6);
    }).catch(() => []);
    const target = dump.find(h => /86/.test(h.text)) || dump[0];
    if (target) { await cdpClick(target.x + target.w / 2, target.y + target.h / 2); await sleep(1000); }
    cc = await currentCode();
  }
  if (cc !== '+86') throw new Error('country code still ' + cc + ', aborting before get-code');
  rec({ ev: 'countryOk', cc });

  await phoneInput.click();
  await phoneInput.fill(PHONE);
  if ((await phoneInput.inputValue().catch(() => '')) !== PHONE) throw new Error('phone fill failed');

  // privacy checkbox: clicking the LABEL does nothing on these panels;
  // force-click the checkbox input itself and read back `checked`.
  const cb = page.locator('input[type="checkbox"]').first();
  if (await cb.count().catch(() => 0)) {
    if (!await cb.isChecked().catch(() => false)) {
      await cb.click({ force: true }).catch(() => {});
      await sleep(400);
    }
    rec({ ev: 'agreement', checked: await cb.isChecked().catch(() => false) });
  }

  // SMS baseline (for the freshness fallback)
  const baseline = await fetchSmsRaw();
  const baselineRaw = baseline ? JSON.stringify(baseline) : '';

  const getBtn = page.getByText(/^获取验证码$/).first();
  if (!await getBtn.isVisible({ timeout: 3000 }).catch(() => false)) throw new Error('get-code button not found');
  const sendEpoch = Math.floor(Date.now() / 1000);
  await getBtn.click({ timeout: 8000 });
  rec({ ev: 'getCodeClick' });

  // ---------------------------------------------------------- solve whirl
  let sentState = await codeSentCheck();
  let cap = null;
  const watchDeadline = Date.now() + 35000;
  while (!sentState.sent && Date.now() < watchDeadline) {
    cap = await discoverCaptcha();
    if (cap) break;
    await sleep(1500);
    sentState = await codeSentCheck();
  }
  rec({ ev: 'captchaWatch', found: !!cap, kind: cap ? cap.kind : '', alreadySent: sentState.sent });

  let calib = FIXED_RATE ? { rateRel: FIXED_RATE } : null;
  let imagesUsed = 0;
  let prevSrc = '';
  let passed = sentState.sent;
  while (!passed && imagesUsed < MAX_IMAGES) {
    if (!cap) {
      await sleep(2500);
      cap = await discoverCaptcha();
      if (!cap) break;
    }
    // wait for a fresh, fully loaded image (src change after each failure)
    {
      const t0 = Date.now();
      while (Date.now() - t0 < 25000) {
        const src = cap.imgs.length ? cap.imgs[0].src : '';
        const loaded = cap.imgs.some(i => i.loaded);
        const loading = /加载中/.test(cap.rootText || '');
        if (loaded && !loading && (!prevSrc || src !== prevSrc || imagesUsed === 0)) break;
        await sleep(1400);
        const fresh = await discoverCaptcha();
        if (fresh) cap = fresh;
      }
    }
    imagesUsed++;
    prevSrc = cap.imgs.length ? cap.imgs[0].src : prevSrc;
    if (cap.kind !== 'rotate') { rec({ ev: 'unexpectedKind', kind: cap.kind }); break; }
    const travel = cap.track && cap.handles && cap.handles[0] ? Math.round(cap.track.box.width - cap.handles[0].box.width) : 320;

    const capImgs = await captureImages(cap, imagesUsed);
    if (!capImgs) { rec({ ev: 'captureFailed', imgIdx: imagesUsed }); cap = null; continue; }
    const est = runEstimator(capImgs, calib ? calib.rateRel : 1.324);
    rec({ ev: 'estimate', imgIdx: imagesUsed, est });
    // health check: a blank / still-loading challenge (std ~ 0) or a broken
    // image (the widget shows a "5201" style error) cannot be solved —
    // refresh for a new image instead of burning drags on it.
    const stdBad = est && est.img_std && (est.img_std.inner < 4 || est.img_std.outer < 4);
    const badText = /5201|图片加载失败|加载失败.*重试/.test(cap.rootText || '');
    if (badText || stdBad || !est || est.error || !est.chosen) {
      rec({ ev: 'badImage', imgIdx: imagesUsed, badText, stdBad });
      cap = null;
      continue;
    }

    if (!calib) {
      // image #1 is the calibration probe
      const cal = await calibrationDrag(cap);
      await sleep(3000);
      if (cal) { calib = cal; rec({ ev: 'calibResult', ...cal }); }
      else rec({ ev: 'calibrationFailed' });
      sentState = await codeSentCheck();
      passed = sentState.sent;
      cap = null;
      continue;
    }

    // solving drags: candidates in order bscan -> tenon -> bscan runner-up
    const candPhi = [];
    const pushPhi = (phi, label) => {
      if (phi != null && !candPhi.some(c => Math.abs(((c.phi - phi) % 360 + 540) % 360 - 180) < 6)) candPhi.push({ phi, label });
    };
    pushPhi(est.bscan && est.bscan.phi_cv2, 'bscan');
    if (est.tenon && est.tenon.total_angle != null) pushPhi((-est.tenon.total_angle % 360 + 360) % 360, 'tenon_-T');
    if (est.bscan && est.bscan.second_phi_cv2 != null) pushPhi(est.bscan.second_phi_cv2, 'bscan-2nd');
    for (let d = 0; d < Math.min(MAX_DRAGS_PER_IMAGE, candPhi.length); d++) {
      const freshCap = await discoverCaptcha();
      if (freshCap) cap = freshCap;
      if (!cap.handles || !cap.handles[0]) break;
      const deltaCss = (((-candPhi[d].phi) % 360) + 360) % 360;
      const px = pxForDelta(deltaCss, calib.rateRel, travel);
      if (px === null) continue;
      const sv = await steppedDragVerify(cap, px, deltaCss, calib.rateRel);
      rec({ ev: 'solveDrag', imgIdx: imagesUsed, drag: d + 1, label: candPhi[d].label, px: Math.round(px), ...sv });
      await sleep(3500);
      sentState = await codeSentCheck();
      const still = await discoverCaptcha();
      if (!still || sentState.sent) { passed = true; break; }
      const newSrc = still.imgs.length ? still.imgs[0].src : '';
      cap = still;
      if (newSrc && newSrc !== prevSrc) break; // widget moved on: next image
      if (/验证失败|请重试/.test(still.rootText || '')) break;
      await sleep(1200);
    }
    cap = null;
  }
  for (let i = 0; i < 8 && !sentState.sent; i++) { await sleep(2000); sentState = await codeSentCheck(); }
  if (!sentState.sent) throw new Error('code not confirmed sent (captcha passed=' + passed + ')');
  rec({ ev: 'codeSent', evidence: sentState.snippet });

  // ---------------------------------------------------------- poll & submit
  let smsCode = '';
  const pollStart = Date.now();
  while (Date.now() - pollStart < 120000) {
    const got = await fetchSmsRaw();
    if (got) {
      const ex = extractSms(got, baselineRaw, sendEpoch);
      if (ex && ex.code && ex.fresh) { smsCode = ex.code; break; }
    }
    await sleep(5000);
  }
  if (!smsCode) throw new Error('no fresh SMS code within 2 minutes');
  rec({ ev: 'smsCodeGot' });

  const codeInput = page.locator('input[placeholder*="验证码"]').first();
  await codeInput.click();
  await codeInput.fill(smsCode);
  const loginBtn = page.locator('button', { hasText: /^登录$/ }).first();
  const lb = (await loginBtn.isVisible({ timeout: 2000 }).catch(() => false)) ? loginBtn : page.getByText(/^登录$/).last();
  await lb.click({ timeout: 8000 });
  rec({ ev: 'loginClick' });
  await sleep(4000);
  let loginOk = false, loginError = '';
  for (let i = 0; i < 10; i++) {
    await sleep(2500);
    const t = await pageText();
    const err = t.match(/验证码(错误|不正确|已过期|失效)[^，。 ]*|验证码不能为空[^，。 ]*|登录失败[^，。 ]*/);
    if (err) { loginError = err[0]; break; }
    const panelGone = !await page.locator('input[placeholder*="手机"]').first().isVisible({ timeout: 600 }).catch(() => false);
    if (panelGone) { loginOk = true; break; }
  }
  rec({ ev: 'loginOutcome', ok: loginOk, error: loginError, url: page.url() });
  if (!loginOk) throw new Error('login not confirmed: ' + loginError);
  console.log('LOGIN OK');
} catch (e) {
  console.error('FAILED:', String(e && e.message || e));
  process.exitCode = 1;
} finally {
  await ctx.close();
}
