export const workbookTools = [
  {
    name: "split_changes",
    description: "Count and total increases, decreases and unchanged rows. Use for net changes or offsets.",
    englishLabel: "Separate positive and negative changes",
    label: "Tách phần tăng và giảm",
  },
  {
    name: "rank_gaps",
    description: "Measure concentration by largest absolute gap and top three combined. Use to prioritize checks.",
    englishLabel: "Measure the concentration of differences",
    label: "Đo mức tập trung của chênh lệch",
  },
];

export function localMetrics(name, deltas) {
  if (name === "split_changes") {
    let up = 0, down = 0, increases = 0, decreases = 0;
    for (const n of deltas) {
      if (n > 0) {
        up++;
        increases += n;
      } else if (n < 0) {
        down++;
        decreases -= n;
      }
    }
    return [deltas.length, up, increases, down, decreases];
  }
  if (name === "rank_gaps") {
    const gaps = deltas.filter(Boolean).map(Math.abs).sort((a, b) => b - a);
    const sum = (values) => values.reduce((a, b) => a + b, 0);
    return [deltas.length, gaps.length, sum(gaps), gaps[0] ?? 0, sum(gaps.slice(0, 3))];
  }
}

// Render the same fixed, numeric disclosure for the user and the model.
export function metricText(name, values, language) {
  if (!Array.isArray(values) || values.length !== 5 ||
      !values.every((n) => Number.isSafeInteger(n) && n >= 0 && n < 1e15)) return;
  const [rows, count, total, a, b] = values;
  if (!rows || rows > 500 || count > rows) return;
  const limit = 1999999999998;
  const valid = (n, sum) => n <= sum && sum <= n * limit;
  const english = language === "en";
  const prefix = english ? "Rows: " + rows + " · Second column minus first\n" : rows + " dòng · Cột thứ hai trừ cột đầu\n";
  if (name === "split_changes" && count + a <= rows && valid(count, total) && valid(a, b))
    return english
      ? prefix + "Increases: " + count + " · Total increase: " + total + " · Decreases: " + a +
        " · Total decrease: " + b + "\nUnchanged: " + (rows - count - a) + " · Net change: " + (total - b)
      : prefix + count + " dòng tăng tổng cộng " + total + " · " + a + " dòng giảm tổng cộng " + b +
      "\nKhông đổi " + (rows - count - a) + " dòng · Chênh lệch ròng " + (total - b);
  const top = Math.min(3, count);
  const tail = count - top;
  if (name === "rank_gaps" && valid(count, total) && a <= limit &&
      b >= a + Math.max(0, top - 1) && b <= top * a &&
      total - b >= tail && total - b <= tail * Math.floor((b - a) / 2))
    return english
      ? prefix + "Mismatches: " + count + " · Total absolute difference: " + total +
        "\nLargest absolute difference: " + a + " · Sum of largest " + top + " absolute differences: " + b
      : prefix + count + " dòng lệch · Tổng độ lệch tuyệt đối " + total +
      "\nLệch lớn nhất " + a + " · Tổng " + Math.min(3, count) + " mức lệch tuyệt đối lớn nhất " + b;
}
