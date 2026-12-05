#!/usr/bin/env python3
"""Offline synthetic self-test for src/whirl_angle.py.

Builds a fake whirl challenge from one synthetic "photo": the outer image
is the full 347x347 picture; the inner image is its centre 211x211 crop
rotated by a known cv2 angle. The estimator must recover the compensating
angle phi = (360 - baked) % 360.

Reference run (live-project history): baked +137 deg -> estimated phi
222.75 vs true 223 (0.25 deg error). Tolerance here: 3 deg.

Run:  python tests/test_whirl_angle.py     (or: pytest tests/)
"""
import sys
from pathlib import Path

import numpy as np
import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from whirl_angle import estimate  # noqa: E402

BAKED_DEG = 137.0
TRUE_PHI = (360.0 - BAKED_DEG) % 360.0  # 223.0
TOL_DEG = 3.0


def make_photo(size=347, seed=7):
    """Photo-like texture: multi-scale smooth blobs + a whisper of grain.

    Radially smooth (like a real photograph) so the seam rings a few px
    apart still correlate; hard-edged shapes would decorrelate them.
    """
    rng = np.random.default_rng(seed)
    img = np.zeros((size, size, 3), np.float64)
    for scale, amp in ((12, 0.55), (28, 0.3), (64, 0.15)):
        small = rng.random((scale, scale, 3), dtype=np.float32)
        up = cv2.resize(small, (size, size), interpolation=cv2.INTER_CUBIC)
        img += amp * up
    img = cv2.GaussianBlur(img, (0, 0), 2.0)
    img = img / img.max() * 255
    grain = rng.normal(0, 2.5, img.shape)
    return np.clip(img + grain, 0, 255).astype(np.uint8)


def build_challenge(tmpdir):
    photo = make_photo()
    outer = photo
    c = 347 // 2
    half = 211 // 2
    inner0 = photo[c - half:c - half + 211, c - half:c - half + 211].copy()
    M = cv2.getRotationMatrix2D((211 / 2.0, 211 / 2.0), BAKED_DEG, 1.0)
    inner = cv2.warpAffine(inner0, M, (211, 211), flags=cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_REFLECT_101)
    ip = str(Path(tmpdir) / "inner.png")
    op = str(Path(tmpdir) / "outer.png")
    cv2.imwrite(ip, inner)
    cv2.imwrite(op, outer)
    return ip, op


def circ_dist(a, b):
    d = abs((a - b) % 360.0)
    return min(d, 360.0 - d)


def test_whirl_angle(tmp_path=None):
    import tempfile
    tmp = str(tmp_path) if tmp_path else tempfile.mkdtemp()
    ip, op = build_challenge(tmp)
    est = estimate(ip, op, inner_disp_w=211, outer_disp_w=347,
                   off_x=0, off_y=0, rate=1.324)
    assert "error" not in est, est
    assert est["img_std"]["inner"] > 10 and est["img_std"]["outer"] > 10, est["img_std"]
    phi = est["bscan"]["phi_cv2"]
    err = circ_dist(phi, TRUE_PHI)
    print(f"bscan phi={phi}  true={TRUE_PHI}  err={err:.2f} deg  "
          f"ncc={est['ncc']}  agreement={est['agreement']}  "
          f"tenon={est['tenon']}")
    assert err <= TOL_DEG, f"phi error {err:.2f} > {TOL_DEG}"
    assert est["agreement"]["ncc_vs_bscan_deg"] <= 4.0, est["agreement"]
    # chosen drag must be consistent with phi at the calibrated rate
    assert circ_dist(est["chosen"]["css_deg"], (-phi) % 360.0) < 0.51


if __name__ == "__main__":
    test_whirl_angle()
    print("test_whirl_angle: PASS")
