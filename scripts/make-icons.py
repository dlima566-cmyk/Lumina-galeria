#!/usr/bin/env python3
"""Gera os ícones do launcher e as telas de splash do Lumina Galeria.

Usado pelo build (GitHub Actions e local), porque os PNGs não ficam no
repositório. Desenha a marca Lumina com Pillow: fundo em gradiente azul,
moldura branca de foto, sol e montanhas.
Requer: pip install pillow
Uso: python3 scripts/make-icons.py   (a partir da raiz do repositório)
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

TOP = (59, 130, 246)      # #3B82F6
BOTTOM = (99, 102, 241)   # #6366F1
WHITE = (255, 255, 255)


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / max(size - 1, 1)
        c = tuple(int(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3))
        for x in range(size):
            px[x, y] = c
    return img


def draw_mark(d, s):
    """Desenha moldura + sol + montanhas proporcionais ao tamanho s."""
    # moldura da foto
    d.rounded_rectangle([s * 0.20, s * 0.25, s * 0.80, s * 0.75],
                        radius=s * 0.07, outline=WHITE, width=max(3, int(s * 0.055)))
    # sol
    d.ellipse([s * 0.36, s * 0.36, s * 0.46, s * 0.46], fill=WHITE)
    # montanhas
    d.polygon([(s * 0.24, s * 0.69), (s * 0.42, s * 0.50), (s * 0.56, s * 0.64),
               (s * 0.66, s * 0.54), (s * 0.76, s * 0.69)], fill=WHITE)


def rounded(img, radius):
    mask = Image.new("L", img.size, 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, img.size[0], img.size[1]], radius=radius, fill=255)
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def icon(size, path, round_icon=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img = gradient(size)
    d = ImageDraw.Draw(img)
    draw_mark(d, size)
    if round_icon:
        img = rounded(img.convert("RGBA"), size // 2)
    img.save(path)
    print("gerado", path)


def splash(w, h, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img = Image.new("RGB", (w, h), (9, 11, 16))  # #090B10
    s = min(w, h) // 2
    mark = gradient(s)
    d = ImageDraw.Draw(mark)
    draw_mark(d, s)
    img.paste(mark, ((w - s) // 2, (h - s) // 2))
    img.save(path)
    print("gerado", path)


def main():
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for dens, size in densities.items():
        d = os.path.join(RES, f"mipmap-{dens}")
        os.makedirs(d, exist_ok=True)
        icon(size, os.path.join(d, "ic_launcher.png"))
        icon(size, os.path.join(d, "ic_launcher_round.png"), round_icon=True)
        icon(int(size * 1.5), os.path.join(d, "ic_launcher_foreground.png"))
    # splash: retrato e paisagem
    for dens, (w, h) in {"mdpi": (320, 470), "hdpi": (480, 640), "xhdpi": (720, 960),
                          "xxhdpi": (1080, 1440), "xxxhdpi": (1440, 1920)}.items():
        splash(w, h, os.path.join(RES, f"drawable-port-{dens}", "splash.png"))
        splash(h, w, os.path.join(RES, f"drawable-land-{dens}", "splash.png"))
    splash(512, 512, os.path.join(RES, "drawable", "splash.png"))
    print("Ícones e splash gerados.")


if __name__ == "__main__":
    main()
