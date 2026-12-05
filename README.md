# whirl-captcha-solver

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.10%2B-blue.svg)](https://www.python.org/)
[![Node](https://img.shields.io/badge/Node-18%2B-green.svg)](https://nodejs.org/)

[中文说明](README.zh-CN.md)

**Solve ByteDance verifyCenter "whirl" (dual-disc rotate) captchas in a real
browser** — intercept the original challenge images, estimate the rotation
angle from the seam between the two discs, calibrate the counter-rotation
rate, and finish with a stepped drag that behaviour scoring accepts.
Includes a slide-puzzle gap finder and a complete, env-driven SMS-login
reference flow.

Built for running **your own** logins and authorised tests that happen to be
gated by these captchas (Feishu-ATS-style recruiting logins are the reference
scenario). See the [disclaimer](#disclaimer).

## Features

- **Seam-ring angle estimation** — the misalignment of a whirl challenge is
  only observable where the two discs meet, so the estimator samples rings
  just inside/outside the seam. Works on weak-texture photos where feature
  matching (ORB/SIFT) finds nothing.
- **Three estimators, cross-validated** — boundary-continuity scan B(φ)
  (primary), annulus-unwrap circular NCC, and [tenon](https://pypi.org/project/tenon/)
  (optional). They must agree within ~4° before anything is dragged.
- **Original-image interception** — angles are estimated from the served
  image bytes, never from screenshots (screenshots composite both discs and
  match against themselves).
- **Self-calibration** — a probe drag measures the discs' live CSS angles
  and fits the rotation rate, instead of trusting constants. (verifyCenter
  whirl: the discs counter-rotate at ±0.662°/px, relative 1.324°/px —
  confirmed identical across four production sites.)
- **Stepped drag** — 12 px steps with pauses, one verification read, no
  overshoot. A fast ease drag with overshoot/pull-back is rejected by this
  widget family even with a perfect angle; drag *shape* is part of the
  solution.
- **Challenge health checks & stop-loss** — broken (`[5201]`) or blank
  (std ≈ 0) images are refreshed, never dragged on; hard budgets of
  3 drags/image and 3 images/session.
- **Slide-puzzle solver** — alpha-mask template matching + Canny edge
  matching for drag-the-piece-into-the-notch captchas.
- **Agent-ready** — ships a [`SKILL.md`](SKILL.md) playbook so AI agents
  can run the whole flow, pitfalls included.

## How it works

```mermaid
flowchart TD
    A[Click 'get code' in a real browser] --> B{Captcha modal?}
    B -->|whirl| C[Intercept original inner/outer images]
    C --> D{Image healthy?<br/>std ≥ 4, no load error}
    D -->|no| E[Refresh / wait for new image]
    E --> C
    D -->|yes| F[Estimate angle: B-scan + NCC + tenon]
    F --> G{Methods agree ≤ ~4°?}
    G -->|no| E
    G -->|yes| H{Rate calibrated?}
    H -->|no| I[Calibration drag on this image<br/>fit counter-rotation rate]
    I --> C
    H -->|yes| J[Stepped drag to target<br/>verify live angle, nudge ≤ 1×]
    J --> K{Passed?}
    K -->|yes| L[Code sent → poll SMS → submit<br/>in the SAME session]
    K -->|no, budget left| C
    K -->|budget exhausted| M[Stop and report]
```

Full rationale, measurements and failure analysis: [docs/METHOD.md](docs/METHOD.md).

## Measured results

Live end-to-end runs (SMS login flows, December 2026). "Solving drag" is the
first drag made with a calibrated rate and a cross-validated estimate:

| Target (all verifyCenter whirl, aid=2039) | Estimate spread | Solving drag | End-to-end angle error | Result |
|---|---|---|---|---|
| Feishu ATS tenant A (job-apply page) | ≤ 3.75° | 1st | 0.15° | login OK |
| Feishu ATS tenant B (job page) | ≤ 0.5° | 1st | 0.32° | login OK |
| Feishu ATSX white-label (own domain) | ≤ 2.5° | 1st | ~0.4° | login OK |
| Feishu ATS tenant C (login page) | ≤ 4.25° | 1st | ≤ 0.5° | login OK |

Offline synthetic self-tests (run in CI):

| Solver | Test | Error |
|---|---|---|
| `whirl_angle.py` | inner disc baked at +137°, recover φ=223° | 0.0° (B-scan), NCC agrees within 0.5° |
| `slide_gap.py` | synthetic notch at known x | 0–2 px |

Also in production use: plain track sliders (e.g. Xianyu/Goofish login) pass
with the same human-like drag discipline (~3.5 s per challenge).

## Quick start

```bash
git clone https://github.com/gaoxinxin98-t/whirl-captcha-solver.git
cd whirl-captcha-solver

# Python estimators
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt

# sanity: offline self-tests (no network, no browser)
python tests/test_whirl_angle.py
python tests/test_slide_gap.py

# estimate one challenge by hand
python src/whirl_angle.py inner.png outer.png 211 347 0 0
# -> {"bscan": {"phi_cv2": ...}, "ncc": {...}, "chosen": {"css_deg": ..., "drag_px": ...}, ...}
```

Run the full reference login flow (Node + a Chromium driven by
[patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs)):

```bash
npm install
npx patchright install chromium

TARGET_URL='https://<tenant>.jobs.example.com/login' \
PHONE='<your phone number>' \
CODE_API_URL='https://<your-sms-endpoint>/api/latest' \
CODE_API_TOKEN='<token>' \
PYTHON_BIN=.venv/bin/python \
node examples/feishu_sms_login.mjs
```

## As a Python library

```python
import sys
sys.path.insert(0, "src")
from whirl_angle import estimate

est = estimate("inner.png", "outer.png",
               inner_disp_w=211, outer_disp_w=347,
               off_x=0, off_y=0, rate=1.324)   # calibrate the rate first!
print(est["chosen"])        # {'phi_cv2': ..., 'css_deg': ..., 'drag_px': ...}
print(est["agreement"])     # cross-method agreement in degrees
if est["img_std"]["inner"] < 4 or est["img_std"]["outer"] < 4:
    print("blank/loading challenge image — refresh instead of solving")
```

```python
from slide_gap import find_gap
res = find_gap("piece.png", "bg.png")
print(res["chosen"])        # {'x': ..., 'via': 'mask+edge-agree'}
```

## As an AI agent skill

Copy this repo (or just `SKILL.md` + `src/`) into your agent's skills
directory. `SKILL.md` is a complete playbook: the step-by-step flow, the
key parameters, the hard stop-loss budgets, and a pitfalls checklist
(iframe coordinate offsets, session binding, country-code resets,
`time`-vs-`ts` freshness bugs, …) written for an agent to follow directly.

Running it as **Muse** (Meta's AI agent)? See
[`docs/RUN-IN-MUSE.md`](docs/RUN-IN-MUSE.md) — a Muse-specific operating
manual covering the local-VM setup, the egress proxy, and why the captcha
step must never go through Muse's built-in browser.

## Configuration

The reference flow is configured purely through environment variables:

| Variable | Required | Meaning |
|---|---|---|
| `TARGET_URL` | yes | Login page URL to open |
| `PHONE` | yes | Phone number to log in with (your own) |
| `CODE_API_URL` | yes | GET endpoint returning your latest SMS as JSON (with the code and an exact `ts` timestamp field) |
| `CODE_API_TOKEN` | no | appended to `CODE_API_URL` as `?token=…` |
| `PROFILE_DIR` | no | persistent browser profile dir (default `./profile`); login state is per-site — keep one per tenant |
| `PROXY_SERVER` | no | proxy for the browser, e.g. `http://127.0.0.1:8080`, if your network needs one |
| `PYTHON_BIN` | no | Python with numpy/opencv for the estimator (default `python3`) |
| `WHIRL_RATE` | no | skip calibration and use this relative deg/px rate (verifyCenter default `1.324` — calibrate on new targets instead) |

## FAQ

**The angle estimate looks right but the drag still fails.**
Change the drag shape before questioning the estimator: use the stepped
drag (12 px steps, pauses, no overshoot, one verification read). Fast
ease drags with overshoot/pull-back fail this widget even at the exact
angle. Also re-check that you calibrated the rate on the `<img>` discs —
reading a wrapper element gives a wrong rate (2.29°/px was measured that
way once; the discs' relative rate is 1.324°/px).

**All three estimators disagree / the score curve is flat.**
Weak-texture challenge image. Don't drag — refresh for a different image.
That's a designed outcome, not a bug.

**The modal shows an image-load error (e.g. `[5201]`) or a blank disc.**
Unusable challenge. The estimator reports `img_std`; the flow waits or
refreshes instead of burning drags on it.

**Can I submit the captcha result by replaying its API instead?**
No — the payload is encrypted and bound to the browser session/device;
replays with correct angles are rejected. Solve inside a real browser.

**Does login state carry between different companies' job sites?**
No. Feishu-ATS-style deployments scope login state per tenant subdomain.
Keep a separate browser profile per tenant.

**Which captchas are *not* covered?**
Click-to-select (image grids, text points), GeeTest-style behavioural
flows beyond the slide puzzle, and anything requiring a human judgement
call. The stop-loss rules make the flow give up and report instead of
thrashing.

## Disclaimer

This project is for running **your own accounts** and **authorised**
testing/research on systems you have permission to access. Captcha
systems exist to keep automation out; using this code to access accounts
or services you are not authorised for, or to violate a site's terms,
may be unlawful in your jurisdiction. You are responsible for your use of
it. The authors provide it "as is", without warranty of any kind.

## Roadmap

- [ ] GeeTest-style slide-puzzle live validation (solver exists, synthetic-tested only)
- [ ] Pluggable drag profiles per widget family
- [ ] Optional AntiCAP-style model estimator as a fourth cross-check
- [ ] Record/replay harness for offline estimator benchmarking on captured challenges

## Contributing

Issues and PRs are welcome — especially: estimator accuracy improvements,
calibration data for other widget families, and additional worked
examples. Please include synthetic or captured test images (with any
personal data removed) when reporting estimation problems, and run the
offline self-tests before submitting:

```bash
python tests/test_whirl_angle.py && python tests/test_slide_gap.py
```

## License

[MIT](LICENSE)
