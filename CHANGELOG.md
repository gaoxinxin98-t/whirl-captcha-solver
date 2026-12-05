# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/).

## [0.1.0] - 2026-12-05

### Added

- `src/whirl_angle.py` — whirl (dual-disc rotate) angle estimation with
  three cross-validated methods: boundary-continuity scan B(φ) (primary),
  annulus-unwrap circular NCC, and optional tenon `rotate_identify`.
  Reports per-method estimates, mutual agreement, image health (`img_std`),
  and the chosen drag distance for a given rotation rate.
- `src/slide_gap.py` — slide-puzzle gap finder: alpha-mask template
  matching + Canny edge matching with agreement-based selection.
- `examples/feishu_sms_login.mjs` — complete reference flow for
  Feishu-ATS-style SMS logins gated by verifyCenter whirl: panel handling
  (country code, privacy checkbox), original-image interception,
  calibration drag (counter-rotation rate fit), stepped solving drag with
  a verification read, same-session SMS polling and submit. Fully
  env-driven (`TARGET_URL`, `PHONE`, `CODE_API_URL`, …).
- `SKILL.md` — AI-agent playbook: flow, key parameters, stop-loss budgets
  (≤ 3 drags/image, ≤ 3 images/session), pitfalls checklist.
- `docs/METHOD.md` — full methodology: seam-ring estimation rationale,
  the counter-rotation mechanism (relative rate 1.324°/px) and how it was
  calibrated, drag-dynamics findings (stepped vs fast drag), challenge
  health checks, behaviour-risk notes.
- Offline synthetic self-tests for both solvers (`tests/`), wired into
  GitHub Actions CI.
- Measured live results on four verifyCenter-whirl login flows: first
  solving drag passed on all four, end-to-end angle error ≤ 0.4°.
