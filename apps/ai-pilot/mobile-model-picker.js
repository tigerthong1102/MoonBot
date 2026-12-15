export function personalPicker({el,t,api,status}) {
  const field = el("personalModel"), search = el("findModel"), panel = el("personalCatalog");
  let view, revision = 0, rows = [], selected;
  function clear() {
    revision++;
    view = selected = undefined;
    rows = [];
    panel.hidden = true;
    field.replaceChildren();
    search.value = "";
    el("modelRate").textContent = "";
  }
  function render() {
    const term = search.value.trim().toLowerCase();
    const options = rows.filter(row => row.model.toLowerCase().includes(term) || row.model === selected).map(row => {
      const option = new Option(row.unavailable ? row.model + " · " + t("model_unavailable") : row.model,row.model);
      option.disabled = Boolean(row.unavailable);
      return option;
    });
    field.replaceChildren(new Option(t("chooseModel"),""),...options);
    field.value = selected ?? "";
    const current = rows.find(row => row.model === selected);
    el("modelRate").textContent = current?.quote
      ? "USD / 1M · ↑ " + current.maxPromptUsdPerMillion + " · ↓ " + current.maxOutputUsdPerMillion
      : selected ? t("model_unavailable") + " · " + selected : "";
  }
  async function show({account,thread,connected,model},force = false) {
    if (!connected || el("provider").value !== "openrouter") { clear(); return; }
    const identity = JSON.stringify([account,thread]);
    if (!force && view === identity) return;
    const keep = view === identity ? selected : model;
    const previousQuote = rows.find(row => row.model === keep)?.quote;
    clear();
    view = identity;
    selected = keep;
    const current = revision;
    panel.hidden = false;
    field.disabled = true;
    render();
    try {
      const result = await (await api("provider/models")).json();
      if (current !== revision) return;
      if (result.account !== account || result.provider !== "openrouter" || result.payer !== "personal" || !Array.isArray(result.models))
        throw Error(t("model_unavailable"));
      rows = result.models;
      if (previousQuote && previousQuote !== rows.find(row => row.model === keep)?.quote) {
        selected = undefined;
        status(t("chooseModel"));
      }
      field.disabled = false;
      render();
    } catch (error) {
      if (current === revision) status(error.message);
    }
  }
  function choice() {
    const row = rows.find(item => item.model === selected);
    if (!row?.quote || field.disabled) throw Error(t("chooseModel"));
    return {model:selected,modelQuote:row.quote};
  }
  search.oninput = render;
  field.onchange = () => { selected = field.value; render(); };
  return {clear,show,choice,selected:() => selected};
}
