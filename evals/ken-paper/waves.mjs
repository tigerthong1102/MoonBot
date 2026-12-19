import assert from "node:assert/strict";

// Completed bars, newest first. A swing needs two already CLOSED bars on each side.
export function waves(rows) {
  assert.ok(rows.length >= 61);
  for (const { c, h, l, v } of rows)
    assert.ok([c, h, l, v].every(Number.isFinite) && h >= c && c >= l && l > 0 && v >= 0, "Invalid OHLCV");
  const pct = (x, y) => +(100 * (x / y - 1)).toFixed(3);
  const avg = (ns) => ns.reduce((a, b) => a + b, 0) / ns.length;
  const { c, v } = rows[0];
  const mean = (n) => avg(rows.slice(0, n).map((b) => b.c));
  const prices = (k, n) => rows.slice(1, n + 1).map((b) => b[k]);
  const atr = avg(
    rows.slice(0, 14).map(({ h, l }, i) => Math.max(h, rows[i + 1].c) - Math.min(l, rows[i + 1].c)),
  );
  const priorVolume = avg(prices("v", 20));
  const pivots = (field, dir) => {
    const points = [];
    for (let i = 2; i < rows.length - 2 && points.length < 2; i++) {
      const value = rows[i][field];
      if ([-2, -1, 1, 2].every((offset) => dir * (value - rows[i + offset][field]) > 0))
        points.push({ ago: i, price: value });
    }
    return points;
  };
  const highs = pivots("h", 1),
    lows = pivots("l", -1);
  const slope = (s) => Math.sign(s[0].price - s[1].price);
  const structure =
    highs.length < 2 || lows.length < 2
      ? "unconfirmed"
      : slope(highs) === 1 && slope(lows) === 1
        ? "higher highs and lows"
        : slope(highs) === -1 && slope(lows) === -1
          ? "lower highs and lows"
          : "mixed";
  const support = Math.min(...prices("l", 20)),
    resistance = Math.max(...prices("h", 20));
  return {
    structure,
    highs,
    lows,
    support,
    resistance,
    close: c,
    breakout: c > resistance ? "up" : c < support ? "down" : "inside",
    change5: pct(c, rows[5].c),
    change20: pct(c, rows[20].c),
    change60: pct(c, rows[60].c),
    aboveMA20Pct: pct(c, mean(20)),
    aboveMA60Pct: pct(c, mean(60)),
    atrPct: +((100 * atr) / c).toFixed(3),
    volumeRatio: priorVolume ? +(v / priorVolume).toFixed(3) : null,
  };
}
