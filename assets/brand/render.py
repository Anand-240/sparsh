#!/usr/bin/env python3
"""Rasterize the Sparsh brand mark into Android and web PNGs.

ImageMagick 6's internal SVG renderer is unreliable, so this draws the same
geometry as icon-foreground.svg directly with ImageMagick primitives, at 4x
supersampling, then downsizes for clean anti-aliasing.

Usage: python3 assets/brand/render.py   (run from the repo root)
"""
import os
import subprocess

os.environ.setdefault("MAGICK_OCL_DEVICE", "OFF")

CONVERT = "/opt/ImageMagick/bin/convert"
IDENTIFY = "/opt/ImageMagick/bin/identify"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
PUBLIC = os.path.join(ROOT, "public")

INDIGO = "#10162F"
TURMERIC = "#FFC531"
RIPPLE = "rgba(53,208,186,0.4)"  # teal #35D0BA at 40%
SS = 4  # supersampling factor

# Geometry in 108-unit canvas space (same as icon-foreground.svg).
BAR = (27, 49, 51, 59)  # x0, y0, x1, y1 ; radius 5
DOTS = [(61, 54), (76, 54)]
DOT_R = 5
ARC_R = 32
ARC_W = 2.0
ARCS = [((81.14, 37.04), (81.14, 70.96)), ((26.86, 70.96), (26.86, 37.04))]


def render(out, w, h, k, bg="none", ripple=True, color=TURMERIC):
    """k = output pixels per canvas unit; the mark is centred in the w x h image."""
    W, H, K = w * SS, h * SS, k * SS
    cx, cy = W / 2.0, H / 2.0

    def p(u, v):
        return cx + (u - 54) * K, cy + (v - 54) * K

    cmd = [CONVERT, "-size", "%dx%d" % (W, H), "xc:none"]
    if bg == "fill":
        cmd += ["-fill", INDIGO, "-draw", "rectangle 0,0 %d,%d" % (W, H)]
    elif bg == "rrect":
        r = 24.0 / 108 * W
        cmd += ["-fill", INDIGO, "-draw",
                "roundrectangle 0,0 %.2f,%.2f %.2f,%.2f" % (W - 1, H - 1, r, r)]
    elif bg == "circle":
        cmd += ["-fill", INDIGO, "-draw",
                "circle %.2f,%.2f %.2f,%.2f" % (cx, cy, cx, 0.5)]
    if ripple:
        d = " ".join(
            "M %.2f,%.2f A %.2f,%.2f 0 0,1 %.2f,%.2f" % (p(*a) + (ARC_R * K, ARC_R * K) + p(*b))
            for a, b in ARCS)
        cmd += ["-fill", "none", "-stroke", RIPPLE, "-strokewidth", "%.2f" % (ARC_W * K),
                "-draw", "stroke-linecap round path '%s'" % d, "-stroke", "none"]
    x0, y0 = p(BAR[0], BAR[1])
    x1, y1 = p(BAR[2], BAR[3])
    r = DOT_R * K
    cmd += ["-fill", color, "-draw",
            "roundrectangle %.2f,%.2f %.2f,%.2f %.2f,%.2f" % (x0, y0, x1, y1, r, r)]
    for u, v in DOTS:
        dx, dy = p(u, v)
        cmd += ["-draw", "circle %.2f,%.2f %.2f,%.2f" % (dx, dy, dx + r, dy)]
    cmd += ["-resize", "%dx%d!" % (w, h), "-strip", "-depth", "8", out]
    subprocess.check_call(cmd)


def main():
    densities = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for name, m in densities.items():
        d = os.path.join(RES, "mipmap-" + name)
        fg = int(108 * m)
        legacy = int(48 * m)
        # Adaptive foreground: 108dp canvas, 1 unit = 1dp.
        render(os.path.join(d, "ic_launcher_foreground.png"), fg, fg, m)
        # Legacy square and round icons: mark scaled 1.3x on the 108-unit artwork.
        k = legacy / 108.0 * 1.3
        render(os.path.join(d, "ic_launcher.png"), legacy, legacy, k, bg="rrect")
        render(os.path.join(d, "ic_launcher_round.png"), legacy, legacy, k, bg="circle")

    # Splash images: keep each file's existing pixel size; mark (54 units wide) ~22% of short side.
    for sub in sorted(os.listdir(RES)):
        f = os.path.join(RES, sub, "splash.png")
        if sub.startswith("drawable") and os.path.exists(f):
            w, h = map(int, subprocess.check_output(
                [IDENTIFY, "-format", "%w %h", f]).decode().split())
            render(f, w, h, 0.22 * min(w, h) / 54.0, bg="fill")

    # Web / PWA icons.
    os.makedirs(PUBLIC, exist_ok=True)
    for s in (192, 512):
        render(os.path.join(PUBLIC, "icon-%d.png" % s), s, s, s / 108.0 * 1.3, bg="rrect")


if __name__ == "__main__":
    main()
