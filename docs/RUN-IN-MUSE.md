# Running this skill inside Muse

A field manual for **Muse** (Meta's personal AI agent) running this repo on
behalf of its user. Everything here was learned in real runs inside a Muse
Linux VM (December 2026): Xianyu/Goofish track sliders and ByteDance
verifyCenter whirl captchas on four production Feishu-ATS-style login
flows, all solved end-to-end. If you are a different agent, most of this
still applies; the Muse-specific parts are the runtime, the egress proxy,
and the permission flow.

## 0. Hard prerequisite: use the local environment, never the built-in browser

This method needs three low-level capabilities:

1. **Network-response interception** — the angle is estimated from the
   original inner/outer image bytes served by the captcha
   (`page.on('response')`), never from screenshots.
2. **Pixel-level stepped dragging** via CDP `Input.dispatchMouseEvent`
   (12 px steps with pauses, trusted events).
3. **Reading the discs' live CSS rotation angles mid-drag** to calibrate
   the rate and to verify position before release.

Muse's built-in (cloud) browser offers **none** of these: it drives pages
at a high level, with seconds of latency per pointer step. In practice a
slider that takes ~3.5 s locally took *minutes* in the built-in browser
and still failed. **Do not attempt the captcha step with the built-in
browser.** Run everything from Muse's local VM: terminal + a self-hosted
Playwright/patchright Chromium, as below. Use the built-in browser, if at
all, only for ordinary reading where no captcha is involved.

## 1. Environment setup

Work in a **persistent** directory. The VM's home (`~/workspace`) survives
restarts and VM replacement; `/tmp` does not — a browser profile or a
half-finished setup left in `/tmp` is simply gone next time.

```bash
cd ~/workspace
git clone https://github.com/gaoxinxin98-t/whirl-captcha-solver.git
cd whirl-captcha-solver

# Python estimators — use a venv (system pip is blocked by PEP 668).
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
pip install "tenon>=0.1.7"        # optional third estimator
```

Dependency gotcha that cost real time: **numpy must stay < 2** (the repo
pins `numpy>=1.26,<2`, i.e. 1.26.4 in practice). tenon's opencv build
(4.5.5) is not ABI-compatible with numpy 2.x; with numpy 2.x installed,
imports fail or crash in ways that look like estimator bugs.

```bash
# Node side: patchright + its own Chromium build + system libraries
npm install
npx patchright install chromium
npx patchright install-deps chromium   # or your distro's equivalent
```

Sanity-check offline before touching a live site:

```bash
python tests/test_whirl_angle.py && python tests/test_slide_gap.py
```

## 2. Network egress in the Muse VM

The Muse VM has **no direct internet access**: traffic leaves through a
runtime egress proxy, and in the reference environment the proxy
credentials **rotated per session**. Two consequences:

- **Configure the proxy through the environment**, never hard-code it:
  the reference flow takes `PROXY_SERVER` (e.g. `http://127.0.0.1:8080`).
  Chromium's own proxy-auth handshake (407 challenge) failed against
  that egress proxy; what worked was a tiny local relay — the browser
  connects to a local unauthenticated CONNECT proxy, and the relay
  forwards upstream with preemptive Basic auth (the same thing curl
  does). If plain `PROXY_SERVER` works in your runtime, skip the relay.
- **The egress proxy re-signs TLS**, so Chromium may throw
  `ERR_CERT_AUTHORITY_INVALID`. The reference flow launches with
  `ignoreHTTPSErrors: true`. That is acceptable for this login-testing
  context only — do not carry the habit elsewhere.

Debugging rule: if pages fail with certificate errors, connection resets
(`ERR_EMPTY_RESPONSE`), or `ERR_PROXY_CONNECTION_FAILED`, **verify the
egress first** (`curl -I <target>` through the same proxy) before
suspecting the solver code. In one real run the proxy was briefly
resetting connections to several Feishu domains while curl through the
relay showed 200 in ~1 s — an upstream hiccup, not a code bug.

Page-load stalls behind the proxy are also normal for these SPAs
(first paint took 10–75 s on Feishu pages). The pattern that works:

- navigate with `waitUntil: 'commit'` instead of a single
  `domcontentloaded` wait;
- then wait for the login panel with a probe loop, and **reload on
  timeout** (one target only rendered after `commit` + auto-reload;
  another needed up to 4 reload rounds, accumulating cached assets,
  before the SPA booted).

## 3. How to run a login flow

A login run is a **long task** (panel wait + captcha + up to 2 min of SMS
polling). Run it in the **background** and read its log; do not block a
foreground call waiting for it:

```bash
TARGET_URL='https://<tenant>.jobs.example.com/login' \
PHONE='<number from env, see §5>' \
CODE_API_URL='...' CODE_API_TOKEN='...' \
PROFILE_DIR="$HOME/workspace/slider-browser-profiles/<site>" \
PROXY_SERVER='http://127.0.0.1:8080' \
PYTHON_BIN=.venv/bin/python \
nohup node examples/feishu_sms_login.mjs > run.log 2>&1 &
tail -f run.log   # the script logs one JSON event per line
```

**Browser profiles** (login state) live **outside the repo**, in a
persistent directory such as `~/workspace/slider-browser-profiles/<site>/`:

- Login state is **scoped per tenant subdomain** on Feishu-ATS-style
  deployments — being logged in on one company's job site does *not*
  carry to another's, even though both are "Feishu". One profile per
  site/tenant, always.
- Before re-running a full login, **probe first**: open the target page
  with the saved profile and check whether the page already shows the
  account (masked phone in the nav) instead of a "Log in" entry. Only
  run the SMS flow if the probe says logged-out.

## 4. Getting the SMS code: two modes

### Mode A — the user has a latest-SMS API (automatic)

If the user's setup exposes a "latest SMS" endpoint, pass it via
`CODE_API_URL` / `CODE_API_TOKEN` and the script polls it itself
(baseline snapshot before send → poll after send, 2 min budget).

Freshness rule, learned the hard way: judge by the **exact `ts` field**
of the payload. A loose field match once read a `time` field first and
discarded a genuine fresh code as "stale", burning the whole run. The
reference implementation prefers the exact `ts` key and falls back to
"payload differs from the pre-send baseline".

### Mode B — no API: the `code.txt` convention

1. The script sends the code, then **stays alive in the same browser
   session**, polling `~/workspace/<workdir>/code.txt` every ~2 s
   (10 min budget).
2. The user receives the SMS and sends the code in chat.
3. The Muse main agent **immediately** writes the bare 6 digits to that
   file. The script picks it up and submits at once.

### The same-session rule (applies to both modes)

**Sending the code and submitting it must happen in one browser
session.** The "code sent" state is bound to the page session. Real
lesson (Xianyu): the code was sent in one session, the browser was
closed, and a new session submitted the (correct, unexpired) code — the
site answered "please send an SMS code first" and the login failed.
Never restart the browser, or re-open the login page, between send and
submit. This is also why the script must stay alive while waiting for
the code instead of exiting and being re-run.

## 5. Permissions and safety in Muse

- **Exec permission prompts are normal.** Shell commands (running the
  scripts, installing packages) trigger Muse's permission requests; the
  user approves them (often "always allow"). A run pausing on a prompt
  is the platform working as designed, not an error — surface it, don't
  try to route around it.
- **Secrets stay in environment variables.** Phone numbers, API tokens
  and proxy credentials are passed via env at run time. Never write them
  into repo files, scripts, logs, or Muse's memory. (In the reference
  runs the SMS-API token was deliberately kept out of memory entirely;
  note that a bare-IP endpoint cannot be registered in the Secure Vault
  API flow, so for such endpoints the user may need to re-provide the
  token in a new conversation.)
- **Scope**: only the user's own accounts and tests the user authorised.
  The reference runs were login-only — no job applications submitted, no
  resumes or listings modified. Keep that boundary unless the user
  explicitly asks for more.
- Respect the stop-loss budgets from `SKILL.md` (≤ 3 drags per image,
  ≤ 3 images per session). Repeated failed attempts raise the target's
  risk scoring and make later attempts harder; stopping and reporting
  is the correct outcome, not a failure of effort.

## 6. Reporting back

Report **per site**, with numbers, and localise any failure to a layer
instead of saying "it didn't work":

- **Captcha**: type seen (whirl / slide-puzzle / track slider / none),
  widget origin if identifiable.
- **Estimate**: the angle from each method (B-scan / NCC / tenon) and
  their spread; the calibrated relative rate if calibration ran.
- **Drag**: number of drags, final live-angle error at release,
  duration.
- **Outcome**: code sent? code retrieved (which mode, how long)? login
  confirmed (what on the page proves it)? profile saved where?

On failure, name the layer that stopped you:

| Layer | Typical evidence |
|---|---|
| Panel | country code stuck on a wrong default (+44/+82 seen in the wild); get-code button dead → privacy checkbox not actually checked |
| Image health | `[5201]` load error, or blank/loading image (std ≈ 0) |
| Estimate | methods disagree > ~4°, or flat B(φ) curve on a weak-texture image → refresh, don't drag |
| Drag | angle right but rejected → drag shape (fast ease + overshoot fails; use the stepped drag) or a stale rate read from a wrapper element instead of the `<img>` discs |
| Session | "please send an SMS code first" despite a correct code → send and submit were split across sessions |
| Risk control | everything correct, still rejected, worsening across attempts → stop; you are likely flagged |

## See also

- [`SKILL.md`](../SKILL.md) — the solver playbook itself (flow, key
  parameters, pitfalls P1–P9).
- [`METHOD.md`](METHOD.md) — how the method works and the measurements
  behind it.
- [`../examples/feishu_sms_login.mjs`](../examples/feishu_sms_login.mjs)
  — the reference flow this manual describes.
