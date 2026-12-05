#!/usr/bin/env python3
"""Gap finder for slide-puzzle captchas (drag the piece into the notch).

Feed it the two ORIGINAL images served by the captcha (intercept them from
the network; screenshots composite piece+background and match themselves):

  slide_gap.py <piece.png> <bg.png>

Method A: alpha-mask template matching (TM_CCORR_NORMED with the piece's
          alpha channel as mask) — finds where the piece content fits.
Method B: Canny edge template matching (TM_CCOEFF_NORMED) — finds the
          notch outline, which is usually drawn with a visible border.

If both methods agree within 6 px their average wins; otherwise the mask
result wins when its score is >= 0.9, else the edge result.

Prints one JSON line:
  {bg_size, piece_size, bg_std, piece_std, alpha_frac, content_left,
   swapped, methods: {mask:{x,y,score,second}, edge:{...}}, chosen:{x, via}}

`chosen.x` is the natural-px x where the piece CONTENT's left edge must end
up in background coordinates. `content_left` is the natural-px offset of the
content's left edge inside the original piece image (0 for a tight piece
image, >0 for a full-size transparent overlay piece) — the drag distance is
(chosen.x - content_left - piece_current_left), scaled by display/natural.

`bg_std`/`piece_std` near 0 means a blank or still-loading image: wait or
refresh the challenge instead of solving it.
"""
import sys, json
import cv2
import numpy as np


def second_peak(res, best_xy, piece_w, suppress_val):
    r2 = res.copy()
    x0 = max(0, best_xy[0] - piece_w // 2)
    x1 = min(r2.shape[1], best_xy[0] + piece_w // 2)
    r2[:, x0:x1] = suppress_val
    _, mx, _, ml = cv2.minMaxLoc(r2)
    return {"x": int(ml[0]), "score": float(mx)}


def find_gap(piece_path, bg_path):
    """Locate the gap. Returns a dict (see module docstring)."""
    bg = cv2.imread(bg_path, cv2.IMREAD_UNCHANGED)
    piece = cv2.imread(piece_path, cv2.IMREAD_UNCHANGED)
    out = {}
    if bg is None or piece is None:
        return {"error": "imread failed", "bg_ok": bg is not None, "piece_ok": piece is not None}
    # If the caller mixed them up (piece has no alpha but bg does), swap.
    out["swapped"] = False
    bg_has_alpha = bg.shape[2] == 4 and float((bg[:, :, 3] < 250).mean()) > 0.02
    piece_has_alpha = piece.shape[2] == 4 and float((piece[:, :, 3] < 250).mean()) > 0.02
    if bg_has_alpha and not piece_has_alpha:
        bg, piece = piece, bg
        out["swapped"] = True
        piece_has_alpha = True

    bg_gray = cv2.cvtColor(bg[:, :, :3], cv2.COLOR_BGR2GRAY)
    piece_full_gray = cv2.cvtColor(piece[:, :, :3], cv2.COLOR_BGR2GRAY)
    out["bg_size"] = [int(bg.shape[1]), int(bg.shape[0])]
    out["piece_size"] = [int(piece.shape[1]), int(piece.shape[0])]
    out["bg_std"] = float(bg_gray.std())
    out["piece_std"] = float(piece_full_gray.std())

    # Crop the piece to its alpha content bbox (tight piece -> no-op crop).
    content_left = 0
    piece_gray = piece_full_gray
    piece_alpha = None
    if piece.shape[2] == 4:
        piece_alpha = piece[:, :, 3]
        out["alpha_frac"] = float((piece_alpha > 10).mean())
        ys, xs = np.where(piece_alpha > 10)
        if len(xs):
            x0, x1 = int(xs.min()), int(xs.max())
            y0, y1 = int(ys.min()), int(ys.max())
            pad = 2
            x0c = max(0, x0 - pad); x1c = min(piece.shape[1] - 1, x1 + pad)
            y0c = max(0, y0 - pad); y1c = min(piece.shape[0] - 1, y1 + pad)
            content_left = x0c
            piece_gray = piece_full_gray[y0c:y1c + 1, x0c:x1c + 1]
            piece_alpha = piece_alpha[y0c:y1c + 1, x0c:x1c + 1]
    out["content_left"] = int(content_left)
    out["piece_crop_size"] = [int(piece_gray.shape[1]), int(piece_gray.shape[0])]

    results = {}
    # Method A: alpha-mask template match (CCORR_NORMED supports mask)
    if piece_alpha is not None and 0.03 < float((piece_alpha > 10).mean()) < 0.995:
        res = cv2.matchTemplate(bg_gray, piece_gray, cv2.TM_CCORR_NORMED, mask=piece_alpha)
        res = np.nan_to_num(res)
        _, mx, _, ml = cv2.minMaxLoc(res)
        entry = {"x": int(ml[0]), "y": int(ml[1]), "score": float(mx)}
        entry["second"] = second_peak(res, ml, piece_gray.shape[1], 0)
        results["mask"] = entry
    # Method B: Canny edge match (alpha contour edges if available)
    bg_e = cv2.Canny(bg_gray, 60, 180)
    if piece_alpha is not None:
        piece_e = cv2.Canny(piece_alpha, 60, 180)
    else:
        piece_e = cv2.Canny(piece_gray, 60, 180)
    if int(piece_e.sum()) > 0 and piece_e.shape[0] <= bg_e.shape[0] and piece_e.shape[1] <= bg_e.shape[1]:
        res = cv2.matchTemplate(bg_e, piece_e, cv2.TM_CCOEFF_NORMED)
        res = np.nan_to_num(res)
        _, mx, _, ml = cv2.minMaxLoc(res)
        entry = {"x": int(ml[0]), "y": int(ml[1]), "score": float(mx)}
        entry["second"] = second_peak(res, ml, piece_e.shape[1], -1)
        results["edge"] = entry
    out["methods"] = results

    chosen = None
    if "mask" in results and "edge" in results:
        if abs(results["mask"]["x"] - results["edge"]["x"]) <= 6:
            chosen = {"x": int(round((results["mask"]["x"] + results["edge"]["x"]) / 2.0)), "via": "mask+edge-agree"}
        elif results["mask"]["score"] >= 0.9:
            chosen = {"x": results["mask"]["x"], "via": "mask"}
        else:
            chosen = {"x": results["edge"]["x"], "via": "edge"}
    elif "mask" in results:
        chosen = {"x": results["mask"]["x"], "via": "mask"}
    elif "edge" in results:
        chosen = {"x": results["edge"]["x"], "via": "edge"}
    out["chosen"] = chosen
    return out


def main(argv):
    piece_path, bg_path = argv[1], argv[2]
    print(json.dumps(find_gap(piece_path, bg_path)))


if __name__ == "__main__":
    main(sys.argv)
