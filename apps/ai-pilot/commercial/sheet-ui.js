import { localMetrics, metricText } from "./workbook.js";

export function sheetPanel(form, status, display) {
  const { kind, book, column, against, text, shareSummary, approveMetrics } = form.elements;
  const el = (id) => document.getElementById(id);
  const preview = el("comparePreview");
  const download = el("compareDownload");
  const analyzing = () => kind.value === "workbook";
  const comparing = () => kind.value === "compare" || analyzing();
  let deltas, metrics;
  let reading, summary, url;

  function discard() {
    reading?.cancel();
    reading = undefined;
    if (url) URL.revokeObjectURL(url);
    url = summary = undefined;
    download.removeAttribute("href");
    preview.textContent = "";
    shareSummary.checked = approveMetrics.checked = false;
    deltas = metrics = undefined;
    el("analysisPreview").textContent = "";
    el("analysisResult").hidden = true;
    el("compareResult").hidden = true;
  }
  function clear() {
    discard();
    book.value = "";
    status.textContent = "";
  }
  column.oninput = against.oninput = () => {
    clear();
    if (!comparing()) text.value = "";
    display();
  };
  approveMetrics.onchange = shareSummary.onchange = display;
  text.oninput = () => {
    if (reading && !comparing()) clear();
    display();
  };
  book.onchange = async () => {
    discard();
    const file = book.files[0];
    const compare = comparing();
    const first = column.value.toUpperCase();
    const second = compare ? against.value.toUpperCase() : undefined;
    if (!compare) text.value = "";
    let reader, timer;
    const ticket = (reading = {
      cancel() {
        clearTimeout(timer);
        reader?.terminate();
      },
    });
    function finish(data) {
      if (ticket !== reading) return;
      ticket.cancel();
      reading = undefined;
      if (!data) {
        status.textContent = "Không đọc được dữ liệu. Kiểm tra tệp, cột, dòng ẩn và công thức.";
      } else if (compare) {
        const blob = new Blob([data.report], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        url = URL.createObjectURL(blob);
        download.href = url;
        deltas = data.deltas;
        summary = data.summary;
        preview.textContent = summary;
        el("compareResult").hidden = false;
        status.textContent = "Đã đối chiếu tại máy. Chưa tính phí AI.";
      } else {
        text.value = data;
        status.textContent = "Đã đọc " + data.split("\n").length + " dòng. Kiểm tra toàn bộ số liệu trước khi gửi.";
      }
      display();
    }
    status.textContent = "Đang đọc bảng tính tại máy…";
    display();
    if (
      !file || file.size > 2000000 || !file.name.toLowerCase().endsWith(".xlsx") ||
      !column.checkValidity() || (compare && (!against.checkValidity() || first === second))
    ) return finish(null);
    timer = setTimeout(() => finish(null), 5000);
    try {
      const bytes = await file.arrayBuffer();
      if (reading !== ticket) return;
      reader = new Worker("/sheet-worker.js");
      reader.onmessage = ({ data }) => finish(data);
      reader.onerror = () => finish(null);
      reader.postMessage({ bytes, column: first, against: second, ...(analyzing() ? { analyze: true } : {}) }, [bytes]);
    } catch {
      finish(null);
    }
  };
  return {
    clear,
    analyze(name) {
      if (!analyzing() || !deltas) return;
      metrics = localMetrics(name, deltas);
      const content = metricText(name, metrics);
      if (!content) throw new Error("Không xác định được phép phân tích.");
      approveMetrics.checked = false;
      el("analysisPreview").textContent = content;
      el("analysisResult").hidden = false;
    },
    ready(step) {
      if (reading) return false;
      if (analyzing()) return step ? !!metrics && approveMetrics.checked : !!deltas;
      return !comparing() || step > 0 || Boolean(summary && shareSummary.checked);
    },
    disclosure: () => ({ metrics, approved: approveMetrics.checked }),
    question: (step) => kind.value === "compare" && !step ? summary + "\n\n" + text.value : text.value,
    hasFile: () => !!(reading || url || book.value),
    show(busy, step) {
      const compare = comparing();
      const visible = compare || kind.value === "sheet";
      el("workSheet").hidden = !visible;
      el("singleHint").hidden = compare;
      el("compareHint").hidden = !compare;
      el("compareSecond").hidden = !compare;
      el("analysisHint").hidden = !analyzing();
      el("compareConsent").hidden = analyzing() || !!step;
      approveMetrics.disabled = busy || step !== 1;
      book.disabled = column.disabled = busy || !!step || !visible;
      against.disabled = busy || !!step || !compare;
      shareSummary.disabled = busy || !!step;
      text.placeholder = compare && !step ? "Ví dụ, tôi nên kiểm tra chênh lệch nào trước?" : "";
    },
  };
}
