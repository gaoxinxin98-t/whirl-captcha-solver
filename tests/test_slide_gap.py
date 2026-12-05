#!/usr/bin/env python3
"""Offline synthetic self-test for src/slide_gap.py.

Builds a fake slide-puzzle challenge: a textured background with a darkened,
outlined notch at a known x, plus a piece image (RGBA) whose content is the
patch that belongs in the notch. The finder must return chosen.x within a
few px of the true gap x.

Reference run (live-project history): synthetic self-test error 2 px.
Tolerance here: 4 px.

Run:  python tests/test_slide_gap.py     (or: pytest tests/)
"""
import sys
from pathlib import Path

import numpy as np
import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from slide_gap import find_gap  # noqa: E402

BG_W, BG_H = 640, 360
GAP_X, GAP_Y, PIECE = 380, 140, 68
TOL_PX = 4


def make_bg(seed=11):
    """Fine-grained detail over a soft colour wash: every 68x68 patch is
    locally unique, like the detail in a real photograph."""
    rng = np.random.default_rng(seed)
    noise = rng.random((BG_H, BG_W, 3), dtype=np.float32)
    noise = cv2.GaussianBlur(noise, (0, 0), 1.0)
    small = rng.random((10, 18, 3), dtype=np.float32)
    wash = cv2.resize(small, (BG_W, BG_H), interpolation=cv2.INTER_CUBIC)
    img = 0.72 * noise + 0.28 * wash
    return (img / img.max() * 255).astype(np.uint8)


def jigsaw_mask(size=PIECE):
    """A blobby puzzle-piece alpha mask."""
    m = np.zeros((size, size), np.uint8)
    cv2.rectangle(m, (10, 14), (size - 10, size - 6), 255, -1)
    cv2.circle(m, (size // 2, 12), 11, 255, -1)   # knob on top
    cv2.circle(m, (size - 8, size // 2), 9, 255, -1)
    return m


def build_challenge(tmpdir):
    bg = make_bg()
    mask = jigsaw_mask()
    patch = bg[GAP_Y:GAP_Y + PIECE, GAP_X:GAP_X + PIECE].copy()

    # piece image: RGBA, content only where the mask is
    piece = np.zeros((PIECE, PIECE, 4), np.uint8)
    piece[:, :, :3] = patch
    piece[:, :, 3] = mask

    # notch in bg: a darkened silhouette of the piece (as real captchas do;
    # the silhouette's intensity step is what the edge method keys on)
    region = bg[GAP_Y:GAP_Y + PIECE, GAP_X:GAP_X + PIECE].astype(np.float64)
    region[mask > 0] *= 0.5
    bg[GAP_Y:GAP_Y + PIECE, GAP_X:GAP_X + PIECE] = region.astype(np.uint8)

    pp = str(Path(tmpdir) / "piece.png")
    bp = str(Path(tmpdir) / "bg.png")
    cv2.imwrite(pp, piece)
    cv2.imwrite(bp, bg)
    return pp, bp


def test_slide_gap(tmp_path=None):
    import tempfile
    tmp = str(tmp_path) if tmp_path else tempfile.mkdtemp()
    pp, bp = build_challenge(tmp)
    res = find_gap(pp, bp)
    assert "error" not in res, res
    assert res["bg_std"] > 10, res["bg_std"]
    chosen = res["chosen"]
    # find_gap reports where the piece's (alpha-cropped) template lands;
    # the content's left edge sits at GAP_X + content_left in bg coords.
    expected_x = GAP_X + res["content_left"]
    print(f"methods={res['methods']}  chosen={chosen}  expected_x={expected_x}")
    assert chosen is not None, res
    err = abs(chosen["x"] - expected_x)
    assert err <= TOL_PX, f"gap x error {err} > {TOL_PX}"


if __name__ == "__main__":
    test_slide_gap()
    print("test_slide_gap: PASS")
