"""Delta、CVD 第一套模型的复算练习。Python 3.10+，不依赖第三方库。

python3 order-flow-replay.py            # 在线读取币安公开行情
python3 order-flow-replay.py ./klines   # 或从指定文件夹读已下载的 12 个 ZIP
加 --trades 列出每笔交易。时间均为 UTC 柱开盘时间，金额为 USDT。
"""
import argparse
import csv
import hashlib
import io
import ssl
from datetime import datetime, timezone
from decimal import Decimal as D
from pathlib import Path
from statistics import median
from typing import NamedTuple
from urllib.request import urlopen
from zipfile import ZipFile

BASE = "https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/5m/"
SIZE, COST, LIMIT = D("0.01"), D("0.0011"), D("6")
# 与每月 .CHECKSUM 核对过的 SHA-256，归档若有修订先停止复算。
MONTHS = {
    "2025-02": "a4859a5b4ad31f41f3ffad1d9a044154ff529c41983b76432ef3f10981b32415",
    "2025-03": "1eb1fb0c76a0e8302abdec42d54b844bd3c3d6d7e6e69ae434aaa1dea445d54d",
    "2025-04": "3ba9f1fd519bad5f190dfe0acda0dd57f904ad5eb848378be329b43cf69b5041",
    "2025-05": "a1f4381240c422cda18464a054b34f75bb32bc5bb9137306e6c9d412e1b160aa",
    "2025-06": "7c005bb32458cc9c797244c49d2be734f626561fb40031fba4b86831e95f06d9",
    "2025-07": "8e4890be772dee102d3f5051fc9da5786f1f5203fd5bf251f47d5d8abcf79209",
    "2025-08": "532cd96e6dad9950b359f43bd308dc7e72b36c236875002b594d1eb5dc4d7639",
    "2025-09": "5ff19de79c102825f41d85810660c2ea339c6c6ef407bae5991870741b975fd8",
    "2025-10": "079e33529c01dfd219ce79428d3c5ff5ef9814005be6ccd091ffe73580607fd2",
    "2025-11": "470e5eecf5c2fb18390f5234897f71d9cec61e2bf31d0152948ce985e0ae583d",
    "2025-12": "5f1f3ad19c8f79fe1f5f8e009bf55fcef306c60990a18d0a75d3b568628c2083",
    "2026-01": "0b95c0dd7a22e374604527581a896930058e6d5426e55d34c9ec3e118a6b979e",
}


class Bar(NamedTuple):
    time: int
    o: D
    h: D
    l: D
    c: D
    volume: D
    delta: D


def load(folder):
    if folder is None:
        context = ssl.create_default_context()
        # 部分 macOS Python 发行版没有配置默认根证书，使用系统证书包。
        if not context.get_ca_certs() and Path("/etc/ssl/cert.pem").is_file():
            context.load_verify_locations("/etc/ssl/cert.pem")
    expected = int(datetime(2025, 2, 1, tzinfo=timezone.utc).timestamp())
    for month, digest in MONTHS.items():
        name = f"BTCUSDT-5m-{month}.zip"
        if folder is not None:
            data = (folder / name).read_bytes()
        else:
            with urlopen(BASE + name, timeout=45, context=context) as response:
                data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"{name} 校验失败")
        with ZipFile(io.BytesIO(data)) as archive:
            raw = archive.open(name.replace(".zip", ".csv"))
            for row in csv.reader(io.TextIOWrapper(raw, encoding="ascii")):
                if int(row[0]) != expected * 1_000_000:
                    raise ValueError(f"{name} 时间不连续")
                o, h, low, c, volume = map(D, row[1:6])
                yield Bar(expected, o, h, low, c, volume, 2 * D(row[9]) - volume)
                expected += 300
    if expected != int(datetime(2026, 2, 1, tzinfo=timezone.utc).timestamp()):
        raise ValueError("样本不足一年")


def aggregate(bars):
    for i in range(0, len(bars), 3):
        a, b, c = bars[i:i+3]
        yield Bar(a.time, a.o, max(a.h, b.h, c.h), min(a.l, b.l, c.l), c.c,
                  a.volume + b.volume + c.volume, a.delta + b.delta + c.delta)


class Trade(NamedTuple):
    entry: int
    exit_bar: int
    buy: D
    sell: D
    reason: str

    @property
    def gross(self):
        return (self.sell - self.buy) * SIZE

    @property
    def net(self):
        return self.gross - (self.buy + self.sell) * SIZE * COST


def eligible(buy, stop):
    return buy > stop and SIZE * (buy - stop + (buy + stop) * COST) <= LIMIT


def exit_trade(bars, entry, stop, count, invalid):
    buy = bars[entry].o
    target = buy + 2 * (buy - stop)
    for j in range(entry, entry + count):
        b = bars[j]
        if b.o >= target:  # 开盘跳过目标，按目标保守记账
            return Trade(entry, j, buy, target, "目标")
        if b.l <= stop:  # 同柱双触且顺序不明先算止损
            return Trade(entry, j, buy, min(stop, b.o), "止损")
        if b.h >= target:
            return Trade(entry, j, buy, target, "目标")
        if invalid(j):
            return Trade(entry, j + 1, buy, bars[j + 1].o, "中线")
    return Trade(entry, entry + count, buy, bars[entry + count].o, "到期")


def delta_trades(bars, filter_delta):
    i = 20
    while i + 6 < len(bars):  # 两根确认、三根持有、下一开盘
        x = bars[i]
        prior = bars[i-20:i]
        i += 1
        if any(b.c >= b.o for b in prior[-2:]):
            continue
        if x.h == x.l or x.c < x.o or 4 * (x.c - x.l) < 3 * (x.h - x.l):
            continue
        typical = median(b.volume for b in prior)
        if not typical or x.volume * 2 < 3 * typical:
            continue
        if filter_delta and 4 * x.delta > -x.volume:
            continue
        for _ in range(2):
            b = bars[i]
            i += 1
            if b.l <= x.l:
                break
            if b.c <= x.c or (filter_delta and (not b.volume or 5 * b.delta < b.volume)):
                continue
            if eligible(bars[i].o, x.l):
                trade = exit_trade(bars, i, x.l, 3, lambda j: False)
                yield trade
                i = trade.exit_bar + 1
            break


def cvd_pairs(bars):
    cvd = []
    for b in bars:
        cvd.append((cvd[-1] if b.time % 86400 else 0) + b.delta)
    i = 3
    while i + 7 < len(bars):
        a, b, c, pull = bars[i-3:i+1]
        i += 1
        if a.time // 86400 != pull.time // 86400:
            continue
        if not (a.o < a.c < b.c < c.c and min(a.delta, b.delta, c.delta) > 0):
            continue
        mid = (a.o + c.c) / 2
        top = cvd[i-2]
        flow_mid = top - (a.delta + b.delta + c.delta) / 2
        if not (mid < pull.c < c.c and flow_mid < cvd[i-1] < top):
            continue
        for _ in range(2):
            j = i
            i += 1
            if bars[j].time // 86400 != a.time // 86400 or bars[j].time % 86400 > 81000:
                break  # 确认柱最迟 22:30 开始，22:45 收完
            if bars[j].c <= mid or cvd[j] <= flow_mid:
                break
            if bars[j].c <= c.c or cvd[j] <= top:
                continue
            if bars[i].o > mid and eligible(bars[i].o, a.o):
                main = exit_trade(bars, i, a.o, 4,
                                  lambda k: bars[k].c <= mid or cvd[k] <= flow_mid)
                copy = exit_trade(bars, i, a.o, 4, lambda k: bars[k].c <= mid)
                yield main, copy  # 固定主规则的入场，只对照出口
                i = main.exit_bar + 1
            break


def report(label, bars, trades, details):
    gross = sum(t.gross for t in trades)
    net = sum(t.net for t in trades)
    peak = equity = drawdown = 0
    for t in trades:
        equity += t.net
        peak = max(equity, peak)
        drawdown = max(drawdown, peak - equity)
    print(f"{label}  笔数 {len(trades)}  毛损益 {gross:.2f}  成本 {gross-net:.2f}"
          f"  净损益 {net:.2f}  净盈利笔数 {sum(t.net > 0 for t in trades)}"
          f"  已平仓最大回撤 {drawdown:.2f}")
    if details:
        for t in trades:
            when = datetime.fromtimestamp(bars[t.entry].time, timezone.utc)
            print(f"{when:%Y-%m-%d %H:%M} 买 {t.buy:.2f} 卖 {t.sell:.2f}"
                  f" {t.reason} 净损益 {t.net:.4f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", nargs="?", type=Path)
    parser.add_argument("--trades", action="store_true")
    args = parser.parse_args()
    five = list(load(args.folder))
    fifteen = list(aggregate(five))
    report("Delta 双过滤", five, list(delta_trades(five, True)), args.trades)
    report("去掉两道 Delta 条件", five, list(delta_trades(five, False)), args.trades)
    pairs = list(cvd_pairs(fifteen))
    report("价格或 CVD 破中线", fifteen, [m for m, _ in pairs], args.trades)
    report("只看价格破中线", fifteen, [c for _, c in pairs], args.trades)
    print("提前卖出改善", sum(m.net > c.net for m, c in pairs),
          "恶化", sum(m.net < c.net for m, c in pairs))
