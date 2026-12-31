// Accept code entry from a localized numeric keyboard without converting
// passwords, punctuation, or recovery keys. Always keep leading zeros.
function localizeCodeField(field) {
  const digits = new Map();
  for (const locale of [document.documentElement.lang || "en", "ar-u-nu-arab", "fa-u-nu-arabext", "en-u-nu-fullwide"]) {
    const number = new Intl.NumberFormat(locale);
    for (let n = 0; n < 10; n++) digits.set(number.format(n), String(n));
  }
  function normalize(event) {
    if (event.isComposing) return;
    const text = field.value.replace(/\p{Decimal_Number}/gu, digit => digits.get(digit) ?? digit);
    if (text !== field.value) {
      const caret = field.selectionStart;
      field.value = text;
      field.setSelectionRange(caret, caret);
    }
  }
  field.addEventListener("input",normalize);
  field.addEventListener("compositionend",normalize);
}

// The gateway device exchange is internal. Only the two user credentials
// and (when required) a second factor are presented in this form.
export function accountSignIn({el,call,run,translate:t,status,signedIn}) {
  const email = el("email"), password = el("password"), otp = el("otp"), factor = el("factor");
  let step = "address", busy = false, sending = false, usePassword = false;
  let lastEmail = email.value.trim();
  const sendCode = el("methodChoice");
  email.autocomplete = "username";
  el("loginButton").setAttribute("aria-live", "polite");
  const values = () => {
    password.value = otp.value = factor.value = "";
  };
  function controls(working) {
    busy = working;
    const entering = step === "address";
    el("device").hidden = el("legacyCode").hidden = true;
    email.readOnly = busy || !entering;
    el("verify").hidden = false;
    el("change").hidden = entering;
    sendCode.hidden = !entering;
    sendCode.disabled = busy || !entering || !email.validity.valid;
    for (const [field,stage] of [[password,"address"],[otp,"email"],[factor,"factor"]]) {
      field.hidden = el(field.id === "otp" ? "codeLabel" : field.id + "Label").hidden = step !== stage;
      field.disabled = field.hidden || (busy && !(field === otp && sending));
      field.required = !field.hidden;
    }
    el("loginButton").hidden = false;
    const label = t(busy ? "loading" : "sign");
    if (el("loginButton").textContent !== label) el("loginButton").textContent = label;
    el("loginButton").disabled = busy || (entering && (!email.validity.valid || !password.value))
      || (step === "email" && !/^\d{8}$/.test(otp.value.trim()))
      || (step === "factor" && !/^[!-~]{6,128}$/.test(factor.value.trim()));
    el("change").disabled = busy;
  }
  function move(next) {
    step = next;
    status();
    controls(busy);
    const field = {address:email,email:otp,factor}[step] ?? el("loginButton");
    if (!field.disabled) field.focus();
    else requestAnimationFrame(() => { if (step === next) field.focus(); });
  }
  function reset() {
    values();
    usePassword = false;
    move("address");
  }
  localizeCodeField(otp);
  localizeCodeField(factor);
  sendCode.onclick = () => {
    if (busy || step !== "address" || !email.reportValidity()) return;
    run(async () => {
      values();
      usePassword = false;
      sending = true;
      move("email");
      try {
        const result = await call("beginLogin", {email:email.value.trim(), method:"email"});
        if (result.step !== "email") throw Error("verification");
        status(result.uncertain ? "deliveryUnconfirmed" : undefined);
      } catch (error) {
        reset();
        throw error;
      } finally {
        sending = false;
      }
    }, true);
  };
  el("change").onclick = () => run(async () => {
    reset();
    await call("cancelLogin");
  }, true);
  for (const field of [email,password,otp,factor]) field.oninput = () => {
    if (field === email) {
      if (lastEmail && lastEmail !== email.value.trim()) password.value = "";
      lastEmail = email.value.trim();
    }
    if (!busy) status();
    controls(busy);
  };
  el("login").onsubmit = event => {
    event.preventDefault();
    if (busy || el("loginButton").disabled) return;
    run(async () => {
      status();
      if (step === "address") {
        usePassword = true;
        const result = await call("beginLogin", {email:email.value.trim(), method:"password"});
        if (result.step !== "password") throw Error("verification");
      }
      const response = await call("login", {
        value:usePassword ? password.value : otp.value.trim(),
        factor:factor.value.trim(), save:true,
      });
      factor.value = "";
      if (response.step === "factor") return move("factor");
      values();
      if (response.step === "pending") {
        move("pending");
        status("verification");
        return;
      }
      if (response.ok !== true) throw Error("verification");
      email.value = "";
      await signedIn();
    }, true);
  };
  return {controls,reset};
}
