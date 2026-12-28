import pandas as pd

df = pd.read_csv("samples.csv")
group_mean = df.groupby("group")["value"].mean()
df["group_mean"] = group_mean
df.to_csv("grouped_out.csv", index=False)
print(df.to_string(index=False))
print("saved grouped_out.csv")
