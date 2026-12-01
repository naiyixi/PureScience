#!/usr/bin/env python3
"""Reads what matplotlib does with a Chinese-labelled figure, as JSON.

Used by docs/evidence/2026-12-02-figure-capture-style-contract.md. It answers two questions the
app's capture-side style contract makes claims about:

  · does the resolved font actually carry the CJK glyphs (glyph index 0 = the figure shows boxes),
    rather than merely "no warning appeared";
  · how many `missing from font` warnings the same cell produces.

Run it against the app's managed environment, with and without the contract's rc file:

  PY=~/.purescience-project/runtime/envs/default-python/bin/python
  MPLBACKEND=Agg "$PY" scripts/perf/figure-glyph-probe.py
  MATPLOTLIBRC=/path/to/matplotlibrc MPLBACKEND=Agg "$PY" scripts/perf/figure-glyph-probe.py

MATPLOTLIBRC is whatever the executor wrote into its figures dir (or generate one with
`ensureFigureStyleRc` — see src/main/notebook/figure-style-contract.ts).
"""

import io
import json
import os
import warnings

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402  (backend must be chosen first)
from matplotlib import font_manager  # noqa: E402
from matplotlib.ft2font import FT2Font  # noqa: E402

CODEPOINTS = {"图": 0x56FE, "表": 0x8868, "时": 0x65F6, "间": 0x95F4, "值": 0x503C}


def render() -> dict:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        fig, ax = plt.subplots(figsize=(2.4, 1.6), dpi=144)
        ax.plot([1, 2, 3], [3, 2, 4], label="A 组")
        ax.set_title("图表示例")
        ax.set_xlabel("时间（小时）")
        ax.set_ylabel("数值")
        ax.grid(True, alpha=0.4)
        ax.legend()
        buffer = io.BytesIO()
        fig.savefig(buffer, format="png", bbox_inches="tight")
        data = buffer.getvalue()
        plt.close(fig)
    missing = [str(w.message) for w in caught if "missing from font" in str(w.message)]
    codepoints = {
        message.split("Glyph ")[1].split(" ")[0]
        for message in missing
        if "Glyph " in message
    }
    return {
        "missing_glyph_warnings": len(missing),
        "missing_codepoints": len(codepoints),
        "png_bytes": len(data),
    }


def font_coverage() -> dict:
    families = list(matplotlib.rcParams["font.sans-serif"])
    path = font_manager.findfont(font_manager.FontProperties(family=families[0]))
    font = FT2Font(path)
    return {
        "first_family": families[0],
        "resolved_font": os.path.basename(path),
        "glyph_index": {char: font.get_char_index(cp) for char, cp in CODEPOINTS.items()},
    }


def main() -> None:
    reading = {
        "matplotlib": matplotlib.__version__,
        "matplotlibrc_env": os.environ.get("MATPLOTLIBRC", ""),
        "text_color": str(matplotlib.rcParams["text.color"]),
        "figure_facecolor": str(matplotlib.rcParams["figure.facecolor"]),
        "axes_titlecolor": str(matplotlib.rcParams["axes.titlecolor"]),
    }
    reading.update(font_coverage())
    reading.update(render())
    print(json.dumps(reading, ensure_ascii=False))


if __name__ == "__main__":
    main()
