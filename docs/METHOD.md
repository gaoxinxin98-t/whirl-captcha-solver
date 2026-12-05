# whirl-captcha-solver — full method notes

How the solver works, why each piece exists, and what the numbers are.
Everything here was measured on live pages (ByteDance verifyCenter whirl,
`aid=2039`) or on synthetic challenges; where a claim is a hypothesis, it
says so.

## 1. Anatomy of a whirl challenge

The widget (verifyCenter, served from `*.snssdk.com` / `rmc.bytedance.com`)
shows a circular photo split into two discs:

- **outer disc** — natural size 347×347, a ring (annulus) of the photo;
- **inner disc** — natural size 211×211, the centre of the same photo,
  rotated by an unknown angle and composited in the middle.

Below the circle is a horizontal track: "drag the slider to complete the
puzzle". While dragging, **the two discs counter-rotate** (see §4). On
release, the widget checks whether the relative angle is ≈ 0 (mod 360).

The same widget gates the "get SMS code" button on Feishu-ATS-style login
pages (including white-label ATSX deployments on customer domains).

## 2. Get the original images — never estimate from screenshots

The angle must be estimated from the two original image files:

- A screenshot of the widget composites both discs at display resolution;
  template-matching it finds *itself*, and the seam signal is destroyed by
  scaling/compositing.
- The originals are served as plain image responses. Intercept them with
  `page.on('response')` and match bodies to the DOM `<img>` elements by URL
  prefix. Fallbacks that also worked: re-download the URLs from the
  challenge payload, or draw the `<img>` elements to a canvas at natural
  size.

Sizes on every site measured: outer 347×347, inner 211×211.

## 3. Angle estimation: three methods, one arbiter

The misalignment is only observable at the **seam** — the circle where the
two discs meet. Interior texture is irrelevant, which is why seam methods
survive weak-texture photos (a vase photo with almost no features broke
whole-image matching completely, all scores flat) while feature matching
does not: ORB/SIFT on whirl images yields ~1 usable match (needs ≥ 8),
per published reverse-engineering write-ups.

| Method | Idea | Measured accuracy |
|---|---|---|
| **Boundary scan B(φ)** (primary) | Rotate the inner image by every φ (2° coarse, 0.25° refine); score = mean abs difference between the ring just inside the seam (inner) and the ring just outside it (outer). Argmin wins. | synthetic error 0.0–0.25°; live end-to-end chain error 0.15–0.4° |
| **Annulus NCC** | Unwrap both seam rings into 1D signals (multi-radius average), circular-shift cross-correlation via FFT, take the peak. | agrees with B(φ) within ~0.5–2.5° on healthy images |
| **tenon `rotate_identify`** (optional) | Published library for dual-rotate captchas (designed for Xiaohongshu, where the discs rotate together at a `speed_ratio`). For whirl, use `total_rotate_angle`; sign is ambiguous. | ~3.75–4° off on whirl — good enough as a cross-check, not as the primary |

Protocol: compute all three; let B(φ) arbitrate the sign/branch of the
other two; drag only when they agree within ~4°. On weak-texture images
all three can fail together (B(φ) curve nearly flat) — the correct move is
to refresh for a different challenge image, not to drag anyway.

## 4. The counter-rotation mechanism (calibration)

Early attempts assumed "drag distance ∝ CSS angle of the inner disc" with
a rate read off a wrapper element: 2.29°/px. Every drag overshot. A
dedicated **calibration drag** — press the handle, step 12 px at a time,
and read the live CSS `transform` angles of the two `<img>` elements at
each stop — showed what actually happens:

- inner disc CSS angle: **+0.662°/px**, outer disc: **−0.662°/px**,
  both linear through the origin; the discs counter-rotate.
- **Relative rate = 1.324°/px**; required drag = target relative angle /
  1.324.

The same values reproduced identically on four different sites/tenants,
so 1.324°/px appears to be a verifyCenter-wide constant — but the
calibration drag costs one challenge image and removes all doubt, so the
reference flow still calibrates on every new target (and the estimator
accepts the rate as a parameter).

Two corollaries:

- At rest, the widget does **not** expose the current angle via CSS (the
  transform only exists mid-drag; the tilt is baked into the image
  pixels). Image estimation is the only way to know the angle before
  touching the handle.
- The 2.29°/px figure came from reading an intermediate wrapper element,
  not the `<img>` discs themselves. When calibrating, read the actual
  image elements.

## 5. Drag dynamics: stepped beats fast

Two drag styles were A/B-tested on live challenges with the angle known
to ≤ 0.5°:

- **Fast ease drag with overshoot + pull-back** (PyTok style, ~1 s):
  **failed repeatedly**, even with the correct distance. 
- **Stepped drag**: ~12 px steps with 230–400 ms pauses, no overshoot,
  one verification read of the live relative angle at the target
  (nudge once if off by > 3°), a ~0.5–0.8 s hold, then release:
  **passed on the first solving drag on all four sites** (end-to-end
  errors 0.15°, 0.32°, ~0.4°, and one more ≤ 0.5° by construction).

Hypothesis (not proven): the widget's behaviour scoring penalises the
velocity profile of the fast drag, or the discs' rendered angle lags the
pointer in a way the stepped drag tolerates. Either way — if your angles
are right and you still fail, change the drag shape before questioning
the estimator.

Note the tension: published write-ups suggest mid-drag pauses/reads can
hurt behaviour scores on some deployments. What is measured here is that
on verifyCenter whirl (aid=2039, PC web), the stepped drag with a single
verification read passed 4/4 first try. Treat drag shape as a per-target
variable.

## 6. Challenge-image health checks

Two failure modes waste drags if you don't check first:

- **Broken image**: the widget shows an error like "image failed to load
  [5201]"; the `<img>` still reports the old natural size. Detect via the
  modal text.
- **Blank/loading image**: an outer disc that is a flat placeholder has
  pixel std ≈ 0. The estimator reports `img_std`; treat std < ~4 as
  unusable, wait for the real image or refresh.

Budget accordingly: ≤ 3 drags per image, ≤ 3 images per session, then
stop and report (see SKILL.md stop-loss rules).

## 7. The SMS login flow around the captcha

- **One session end-to-end.** The "code sent" state is bound to the page
  session: send the code, keep the browser open, poll for the code,
  submit in the same session. Restarting the browser between send and
  submit loses the state (the form then complains "please request a code
  first" even though the code itself is valid).
- **Country code is chosen by exit-IP geography** (+82, +44, … seen in
  the wild). Set it to the number's real country code and *re-check it
  right before submitting* — the form can reset it.
- **Privacy checkbox**: clicking the label does nothing; force-click the
  checkbox input and read back `checked`. If it isn't checked, the
  get-code button silently does nothing.
- **Code freshness**: when polling a "latest SMS" API, key freshness on
  the exact `ts` field. A loose field match once hit `time` before `ts`
  and a genuine fresh code was discarded as stale. Belt and braces:
  snapshot the latest message *before* sending and accept a changed
  payload as fresh.

## 8. Behaviour-risk notes

- The widget scores the whole trajectory (acceleration, y-jitter, pauses,
  endpoint behaviour), not just the final angle. Human-like drag
  generation (CDP trusted mouse events, small timing randomness) is part
  of the solution, not decoration.
- Pure-protocol submission is a dead end on this widget family: the
  challenge payload is encrypted and bound to device/cookies/session,
  and replayed submissions with correct angles are rejected. Solve in a
  real browser session.
- Login state on Feishu ATS is **per tenant subdomain** — being logged in
  on one company's jobs site does not carry to another's. Persist one
  browser profile per tenant you actually use.
- Don't hammer: repeated failures can raise the target's risk level and
  make later challenges harder (adaptive thresholds). The stop-loss
  budget exists for this reason too.

## 9. Slide-puzzle captchas (the other common shape)

`src/slide_gap.py` covers drag-the-piece-into-the-notch puzzles:

- **Mask match**: `TM_CCORR_NORMED` with the piece's alpha channel as the
  mask — finds where the piece content fits. (Caveat: CCORR is
  brightness-dominated; it is reliable when the piece content is an exact
  copy, as served, and its score clearly separates. On smooth synthetic
  textures it saturates — validate on your target's real images.)
- **Edge match**: Canny edges of the background vs the piece's alpha
  contour, `TM_CCOEFF_NORMED` — keys on the notch silhouette.
- If both agree within 6 px, average; else prefer a mask score ≥ 0.9,
  else the edge result. Synthetic self-test: 0–2 px error.

Drag distance = (chosen.x − content_left − piece_current_left) ×
(display_width / natural_width), then drag with the same human-like
trajectory discipline.
