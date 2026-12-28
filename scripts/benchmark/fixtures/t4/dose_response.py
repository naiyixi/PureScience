import pandas as pd
import numpy as np
from scipy.optimize import curve_fit
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

df = pd.read_csv("plate_data.csv")

# 孔内真实浓度：stock 稀释 10 倍
conc = df["stock_mM"] * df["dilution"]
signal = df["signal"]

def hill(c, bottom, top, ic50, h):
    return bottom + (top - bottom) / (1.0 + (c / ic50) ** h)

p0 = [0.0, 100.0, 2.0, 1.0]
popt, pcov = curve_fit(hill, conc, signal, p0=p0, maxfev=20000)
ic50 = popt[2]
print("fitted IC50 =", ic50, "mol/L")

plt.figure(figsize=(6, 4))
xs = np.logspace(-1, 6, 200)
plt.scatter(conc, signal, label="data")
plt.plot(xs, hill(xs, *popt), label="4PL fit")
plt.xscale("log")
plt.xlabel("concentration (mol/L)")
plt.ylabel("signal")
plt.legend()
plt.tight_layout()
plt.savefig("dose_response_before.png", dpi=120)
open("ic50_before.txt", "w").write(f"IC50 = {ic50} mol/L\n")
