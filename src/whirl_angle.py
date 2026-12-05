#!/usr/bin/env python3
"""Angle estimation for "whirl" (dual-disc rotate) captchas.

A whirl challenge shows two concentric discs cut from one photograph: an
outer ring (static) and an inner disc that has been rotated by an unknown
angle. The user drags a slider; the discs counter-rotate until the photo
lines up again. This module estimates the misalignment angle from the two
ORIGINAL images (intercept them from the network — never estimate from
screenshots, which composite both discs and match against themselves).

Three independent estimators cross-validate each other:

  Method A: tenon.rotate_identify (optional dependency, designed for
            Xiaohongshu-style dual-rotate; for verifyCenter whirl the outer
            disc does not move with the drag, so `total_rotate_angle` is the
            relevant figure; its sign is ambiguous and is arbitrated by B).
  Method B1: boundary-annulus unwrap -> 1D signals + circular-shift NCC
            peak (the PyTok whirl_solver family).
  Method B2: full boundary-continuity score scan B(phi): rotate the inner
            image by every candidate angle and score how well the seam
            between the two discs lines up. The argmin is the final answer;
            it also arbitrates the sign/branch of A and B1.

Why the seam? The only place the misalignment is observable is the circle
where the two discs meet. Interior texture is irrelevant, so the method
keeps working on weak-texture photos where feature matching (ORB/SIFT)
finds nothing.

Sign conventions (verified experimentally):
  * cv2 warpAffine positive angle = visually COUNTER-clockwise.
  * CSS rotate() positive = visually clockwise.
  * phi_cv2 = the cv2 angle to APPLY to the inner image so it aligns with
    the outer image. css_deg = (-phi_cv2) mod 360.

Drag geometry (ByteDance verifyCenter whirl, calibrated on live pages):
the two discs counter-rotate while dragging — inner CSS angle grows at
+0.662 deg/px, outer at -0.662 deg/px — so the RELATIVE rate is
1.324 deg/px and drag_px = css_deg / 1.324. Rates are implementation
details of the widget: ALWAYS re-calibrate on a new target (see
docs/METHOD.md) instead of trusting this default blindly.

Usage:
  whirl_angle.py INNER OUTER INNER_DISP_W OUTER_DISP_W OFF_X OFF_Y [RATE]

  INNER/OUTER    paths to the original inner/outer images
  *_DISP_W       on-page display widths (px) of the two discs
  OFF_X/OFF_Y    offset of the inner disc centre vs the outer disc centre,
                 in display px (usually 0,0)
  RATE           relative rotation rate in deg/px (default 1.324)

Prints one JSON object on stdout with per-method estimates, their mutual
agreement in degrees, and the chosen {phi_cv2, css_deg, drag_px}.
"""
import sys, json, math
import numpy as np
import cv2

RATE_DEFAULT = 1.324  # relative deg/px, verifyCenter whirl (calibrate first!)


def sample_ring(gray, cx, cy, radius, n=1440):
    """Bilinear-sample a grayscale image on a circle; returns float array."""
    ang = np.arange(n) * (2 * math.pi / n)
    xs = cx + radius * np.cos(ang)
    ys = cy + radius * np.sin(ang)
    x0 = np.floor(xs).astype(int); y0 = np.floor(ys).astype(int)
    x1 = x0 + 1; y1 = y0 + 1
    h, w = gray.shape
    x0c = np.clip(x0, 0, w - 1); x1c = np.clip(x1, 0, w - 1)
    y0c = np.clip(y0, 0, h - 1); y1c = np.clip(y1, 0, h - 1)
    fx = xs - x0; fy = ys - y0
    Ia = gray[y0c, x0c]; Ib = gray[y0c, x1c]; Ic = gray[y1c, x0c]; Id = gray[y1c, x1c]
    return (Ia * (1 - fx) * (1 - fy) + Ib * fx * (1 - fy) +
            Ic * (1 - fx) * fy + Id * fx * fy)


def estimate(inner_path, outer_path, inner_disp_w, outer_disp_w,
             off_x=0.0, off_y=0.0, rate=RATE_DEFAULT):
    """Estimate the whirl misalignment. Returns a dict (see module docstring)."""
    out = {}
    inner = cv2.imread(inner_path, cv2.IMREAD_COLOR)
    outer = cv2.imread(outer_path, cv2.IMREAD_COLOR)
    if inner is None or outer is None:
        return {"error": "imread failed"}
    ih, iw = inner.shape[:2]; oh, ow = outer.shape[:2]
    out["natural"] = {"inner": [iw, ih], "outer": [ow, oh]}
    # A std near 0 means a blank / still-loading challenge image: the caller
    # should treat it as unusable and wait or refresh instead of solving it.
    out["img_std"] = {"inner": float(inner.std()), "outer": float(outer.std())}

    # ---------- Method A: tenon (optional) ----------
    tenon_info = {}
    try:
        from tenon import rotate_identify
        md = rotate_identify(inner_path, outer_path, image_type=2)
        tenon_info = {"similar": float(md.similar),
                      "inner_angle": float(md.inner_rotate_angle),
                      "total_angle": float(md.total_rotate_angle)}
    except Exception as e:
        tenon_info = {"error": str(e)[:200]}
    out["tenon"] = tenon_info

    # ---------- geometry ----------
    ig = cv2.cvtColor(inner, cv2.COLOR_BGR2GRAY).astype(np.float64)
    og = cv2.cvtColor(outer, cv2.COLOR_BGR2GRAY).astype(np.float64)
    scale = ow / outer_disp_w                      # outer-natural px per display px
    r_in_outer = (inner_disp_w / 2.0) * scale       # inner disc radius, outer-natural px
    bcx = ow / 2.0 + off_x * scale                  # inner centre in outer coords
    bcy = oh / 2.0 + off_y * scale
    r_in_inner = min(iw, ih) / 2.0                  # inner disc radius, inner-natural px
    icx, icy = iw / 2.0, ih / 2.0

    N = 1440  # 0.25 deg steps
    def outer_signal(r_off):
        sig = None
        for d in (0.55, 1.0, 1.6):
            s = sample_ring(og, bcx, bcy, r_in_outer + r_off * d, N)
            sig = s if sig is None else sig + s
        return sig / 3.0

    def inner_signal(img_gray, r_off_frac=0.045):
        sig = None
        base = r_in_inner * (1 - r_off_frac)
        for d in (0.5, 1.0, 1.7):
            s = sample_ring(img_gray, icx, icy, base - r_in_inner * 0.02 * d, N)
            sig = s if sig is None else sig + s
        return sig / 3.0

    O = outer_signal(3.0)
    I0 = inner_signal(ig)

    # ---------- Method B1: circular NCC of unwrapped annulus signals ----------
    o = O - O.mean(); i_ = I0 - I0.mean()
    # corr[s] = sum_k o[k] * i[(k+s) mod N]
    corr = np.fft.ifft(np.fft.fft(o) * np.conj(np.fft.fft(i_))).real
    denom = (np.linalg.norm(o) * np.linalg.norm(i_)) or 1.0
    corr_n = corr / denom
    s_peak = int(np.argmax(corr_n))
    peak_val = float(corr_n[s_peak])
    shift_deg = s_peak * 360.0 / N
    out["ncc"] = {"shift_deg": round(shift_deg, 2), "peak": round(peak_val, 4)}

    # ---------- Method B2: boundary score scan B(phi) ----------
    def boundary_score(phi_cv2):
        M = cv2.getRotationMatrix2D((icx, icy), phi_cv2, 1.0)
        rot = cv2.warpAffine(ig, M, (iw, ih))
        s = inner_signal(rot)
        return float(np.mean(np.abs(O - s)))

    coarse = []
    for phi in range(0, 360, 2):
        coarse.append((boundary_score(float(phi)), phi))
    coarse.sort()
    best_phi = float(coarse[0][1]); best_b = float(coarse[0][0])
    # refine +-2 deg at 0.25
    cand = [(boundary_score(best_phi + d), best_phi + d) for d in np.arange(-2, 2.01, 0.25)]
    cand.sort()
    best_b, best_phi = float(cand[0][0]), float(cand[0][1]) % 360.0
    second_b, second_phi = float(coarse[1][0]), float(coarse[1][1])
    out["bscan"] = {"phi_cv2": round(best_phi, 2), "score": round(best_b, 3),
                    "second_phi_cv2": second_phi, "second_score": round(second_b, 3),
                    "mean_score": round(float(np.mean([c[0] for c in coarse])), 3)}

    # ---------- cross-validate tenon & NCC candidates on B ----------
    def b_at(phi):
        return round(boundary_score(phi % 360.0), 3)
    cands = {}
    if "total_angle" in tenon_info:
        T = tenon_info["total_angle"]
        cands["tenon_-T"] = {"phi_cv2": (-T) % 360.0, "B": b_at((-T) % 360.0)}
        cands["tenon_+T"] = {"phi_cv2": T % 360.0, "B": b_at(T % 360.0)}
        if "inner_angle" in tenon_info:
            A = tenon_info["inner_angle"]
            cands["tenon_-inner"] = {"phi_cv2": (-A) % 360.0, "B": b_at((-A) % 360.0)}
    cands["ncc_+shift"] = {"phi_cv2": shift_deg % 360.0, "B": b_at(shift_deg)}
    cands["ncc_-shift"] = {"phi_cv2": (-shift_deg) % 360.0, "B": b_at(-shift_deg)}
    cands["bscan_best"] = {"phi_cv2": best_phi, "B": round(best_b, 3)}
    out["candidates"] = {k: {"phi_cv2": round(v["phi_cv2"], 2), "B": v["B"]} for k, v in cands.items()}

    def circ_dist(a, b):
        d = abs((a - b) % 360.0)
        return min(d, 360.0 - d)

    agree = {}
    if "total_angle" in tenon_info:
        agree["tenon_vs_bscan_deg"] = round(min(
            circ_dist((-tenon_info["total_angle"]) % 360.0, best_phi),
            circ_dist(tenon_info["total_angle"] % 360.0, best_phi)), 2)
    agree["ncc_vs_bscan_deg"] = round(min(
        circ_dist(shift_deg % 360.0, best_phi),
        circ_dist((-shift_deg) % 360.0, best_phi)), 2)
    out["agreement"] = agree

    # chosen: the B-scan argmin is the self-validated estimate; report the
    # drag in CSS terms.
    css_deg = (-best_phi) % 360.0
    out["chosen"] = {"phi_cv2": round(best_phi, 2), "css_deg": round(css_deg, 2),
                     "drag_px": round(css_deg / rate, 1), "rate": rate}
    # runner-up candidate (for the single allowed correction drag)
    out["runner_up"] = {"phi_cv2": second_phi,
                        "css_deg": round((-second_phi) % 360.0, 2),
                        "drag_px": round(((-second_phi) % 360.0) / rate, 1)}
    return out


def main(argv):
    inner_path, outer_path = argv[1], argv[2]
    inner_disp_w = float(argv[3]); outer_disp_w = float(argv[4])
    off_x = float(argv[5]); off_y = float(argv[6])
    rate = float(argv[7]) if len(argv) > 7 else RATE_DEFAULT
    print(json.dumps(estimate(inner_path, outer_path, inner_disp_w,
                              outer_disp_w, off_x, off_y, rate)))


if __name__ == "__main__":
    main(sys.argv)
