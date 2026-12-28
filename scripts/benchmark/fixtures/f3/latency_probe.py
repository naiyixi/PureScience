import random, json, time

random.seed(11)
out = []
for q in range(5):
    for repeat in range(10):
        base = 180 + q * 35
        latency = base + random.gauss(0, 25)
        if random.random() < 0.08:
            latency += random.uniform(600, 1400)  # occasional network spike
        latency = max(20.0, round(latency, 1))
        out.append({"query": f"q{q+1}", "repeat": repeat + 1, "latency_ms": latency})
print(json.dumps(out))
print("total", len(out))
