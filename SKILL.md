---
name: whirl-captcha-solver
description: Solve ByteDance verifyCenter "whirl" (dual-disc rotate) captchas and slide-puzzle captchas in a real browser — intercept the original challenge images, estimate the angle from the seam ring, calibrate the counter-rotation rate, and drag in steps. Use when a login or SMS "get code" flow you are authorised to run is gated by a rotate/slider captcha (e.g. Feishu-ATS-style login pages, Xianyu/Goofish sliders).
---

# whirl-captcha-solver — agent playbook

You are solving a captcha that gates a flow the user is authorised to run
(their own account, their own login). Work in a real browser with trusted
input events (Playwright/patchright + CDP `Input.dispatchMouseEvent`).
Never try to replay the captcha protocol directly — it is encrypted and
session-bound; that path is proven dead.

## Running inside Muse

If you are **Muse** (Meta's personal AI agent), read
[`docs/RUN-IN-MUSE.md`](docs/RUN-IN-MUSE.md) before your first run. The
short version:

- **Local environment only.** This needs network-response interception,
  pixel-level CDP stepped drags, and reading the discs' live CSS angles
  mid-drag. Muse's built-in (cloud) browser has none of these — do not
  attempt the captcha step with it; sliders take minutes there and fail.
- **Setup**: clone into `~/workspace` (persistent; `/tmp` is lost on VM
  replacement), Python venv with **numpy pinned < 2** (tenon's opencv is
  ABI-incompatible with numpy 2.x), `npm install` + patchright Chromium.
- **Egress**: the VM reaches the internet through a proxy — pass it via
  `PROXY_SERVER`; if cert errors or connection resets appear, verify the
  egress with curl before suspecting the code. SPA loads may need
  `waitUntil: 'commit'` plus a reload loop.
- **Run long, in the background**, and read the JSON event log; keep
  browser profiles outside the repo, one per tenant subdomain, and probe
  for an existing login before re-running an SMS flow.
- **SMS codes**: poll the user's latest-SMS API (`CODE_API_URL`,
  freshness by the exact `ts` field) or use the `code.txt` convention —
  either way, send and submit in **one** browser session.
- **Secrets** (phone, tokens) go in environment variables only — never
  in files or memory. Exec permission prompts are the normal Muse flow.

## When to use

- A "drag the slider to complete the puzzle" modal with a **circular
  image split into two discs** appears (ByteDance verifyCenter **whirl**):
  use the whirl flow below.
- A **slide-puzzle** (drag a piece into a notch) appears: use
  `src/slide_gap.py` for the gap x, then drag with the same discipline.
- A plain **track slider** (drag to the end): human-like ease drag with
  y-jitter and a short hold before release.

## Whirl flow (step by step)

1. **Set up the form first.** On Feishu-ATS-style panels: set the phone
   country code to the number's real code (the panel pre-selects by
   exit-IP geography — +44/+82 are common wrong defaults; verify by
   reading the phone row's text, not the whole page). Fill the phone
   number. **Force-click the privacy checkbox input itself** (clicking
   the label does nothing) and read back `checked=true` — if unchecked,
   the get-code button silently ignores clicks.
2. **Snapshot the SMS inbox state** (if you poll a latest-SMS API): save
   the current latest payload as the freshness baseline.
3. **Click "get code"** and watch for the captcha modal (it lives in an
   iframe; see pitfall P1).
4. **Health-check the challenge image** before solving: if the modal
   shows a load error (e.g. `[5201]`) or the image std ≈ 0 (blank /
   still loading), refresh/wait for a new image. Never drag on a bad
   image.
5. **Intercept the two original images** from network responses
   (`page.on('response')`, match bodies to DOM img src prefixes).
   Outer ≈ 347×347, inner ≈ 211×211. Never estimate from screenshots.
6. **Estimate the angle**: run `src/whirl_angle.py INNER OUTER
   INNER_DISP_W OUTER_DISP_W OFF_X OFF_Y [RATE]`. Trust `bscan.phi_cv2`;
   require NCC (and tenon, if installed) to agree within ~4°. If all
   methods disagree or the B(φ) curve is flat (weak texture), refresh
   for another image instead of dragging.
7. **Calibrate on image #1** (skip only if the target is a known
   verifyCenter deployment and you accept the default): press the
   handle, step 12 px × 6, read both discs' live CSS angles at each
   stop, fit rate per disc. Relative rate = rateInner − rateOuter.
   verifyCenter reference: inner +0.662°/px, outer −0.662°/px →
   **relative 1.324°/px**. Read the `<img>` elements, not wrappers.
8. **Solve on the next image** with a **stepped drag**: 12 px steps with
   230–400 ms pauses, no overshoot/pull-back; at the target, read the
   live relative angle once and nudge once if off by > 3°; hold
   ~0.5–0.8 s; release. Drag px = target css_deg / relative rate
   (choose the smallest positive solution within track travel).
   A fast ease drag with overshoot fails this widget even with a
   perfect angle — drag shape is part of the solution.
9. **Confirm the code was sent** (resend countdown visible), then poll
   your SMS source **in the same browser session** and submit the code
   immediately. Freshness: exact `ts` field first, baseline-diff as
   fallback (see pitfall P6).

## Stop-loss (hard limits)

- ≤ **3 drags per challenge image**, ≤ **3 images per session**.
- After that: stop, report exactly where it failed (image health,
  estimate disagreement, drag result), and let a human decide. Do not
  loop forever — repeated failures raise the target's risk scoring and
  make later attempts harder.

## Key parameters

| Parameter | Value | Notes |
|---|---|---|
| Relative rotation rate | 1.324 °/px | verifyCenter whirl; **calibrate first** on new targets |
| Per-disc rates | +0.662 / −0.662 °/px | discs counter-rotate |
| Step drag | 12 px steps, 230–400 ms pauses | no overshoot; one verification read; ≤ 1 nudge |
| Estimator agreement gate | ≤ ~4° | else refresh the image |
| Image health | std ≥ ~4, no `[5201]` text | else refresh/wait |
| Budgets | 3 drags/image, 3 images/session | then stop and report |

## Pitfalls (all learned the hard way)

- **P1 iframe coordinates.** Captcha element boxes from
  `frame.evaluate` are frame-local. Add `frame.frameElement()
  .boundingBox()` offset before sending CDP mouse events, or every drag
  lands on empty page.
- **P2 Modal discovery.** The modal's close button has "captcha" in its
  class — a "deepest captcha element" search locks onto it and you end
  up dragging the close button. Anchor on the close button/title and
  climb to the root that contains images + track (width 280–640).
- **P3 Screenshots lie.** Estimating from widget screenshots composites
  both discs and matches the image against itself. Intercept originals.
- **P4 Wrong element, wrong rate.** Reading the angle from a wrapper
  element once produced 2.29°/px (an intermediate layer); the discs
  themselves give 1.324°/px relative. Calibrate on the `<img>` discs.
- **P5 Session binding.** Send-code state lives in the page session.
  Restarting the browser before submitting invalidates the flow even
  with a correct code.
- **P6 `time` vs `ts`.** Loose timestamp field matching can read `time`
  before `ts` and discard a fresh code as stale. Match the exact key.
- **P7 Country code resets.** Re-check the country code right before
  submitting the code; forms reset it when re-rendered.
- **P8 Login state is per-subdomain** on multi-tenant ATS deployments;
  keep one browser profile per tenant.
- **P9 SPA loads can stall** behind proxies: navigate with
  `waitUntil: 'commit'` plus a panel-wait/reload loop instead of a
  single `domcontentloaded` wait.

## Files

- `src/whirl_angle.py` — whirl angle estimation (JSON in/out via CLI).
- `src/slide_gap.py` — slide-puzzle gap finder.
- `examples/feishu_sms_login.mjs` — complete reference flow (env-driven).
- `docs/METHOD.md` — the full method, measurements, and rationale.
- `docs/RUN-IN-MUSE.md` — operating manual for running all of this inside
  Muse (environment, egress proxy, run/report discipline).
