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
  let step = "address", busy = false, usePassword = false;
  const values = () => {
    password.value = otp.value = factor.value = "";
  };
  function controls(working) {
    busy = working;
    const choosing = step === "method" || step === "password";
    el("device").hidden = el("legacyCode").hidden = true;
    email.readOnly = busy || step !== "address";
    el("verify").hidden = el("change").hidden = step === "address";
    el("methods").hidden = !choosing;
    for (const method of ["method","password"]) {
      const button = el(method + "Choice");
      button.disabled = busy;
      button.setAttribute("aria-pressed",String(step === method));
    }
    for (const [field,stage] of [[password,"password"],[otp,"email"],[factor,"factor"]]) {
      field.hidden = el(field.id === "otp" ? "codeLabel" : field.id + "Label").hidden = step !== stage;
      field.disabled = busy || field.hidden;
      field.required = !field.hidden;
    }
    el("loginButton").hidden = false;
    el("loginButton").textContent = t(step === "address" ? "deviceLogin" : step === "method" ? "loginButton" : "sign");
    el("loginButton").disabled = busy || (step === "address" && !email.validity.valid)
      || (step === "password" && !password.value) || (step === "email" && !/^\d{8}$/.test(otp.value.trim()))
      || (step === "factor" && !/^[!-~]{6,128}$/.test(factor.value.trim()));
    el("change").disabled = busy;
  }
  function move(next) {
    step = next;
    status();
    controls(busy);
    const field = {address:email,password,email:otp,factor}[step] ?? el("loginButton");
    requestAnimationFrame(()=>field.focus());
  }
  function reset() {
    values();
    move("address");
  }
  localizeCodeField(otp);
  localizeCodeField(factor);
  el("methodChoice").textContent = t("codeLabel");
  el("passwordChoice").textContent = t("passwordLabel");
  el("methodChoice").onclick = () => { values(); move("method"); };
  el("passwordChoice").onclick = () => { values(); move("password"); };
  el("change").onclick = () => run(async () => {
    reset();
    await call("cancelLogin");
  });
  for (const field of [email,password,otp,factor]) field.oninput = () => {
    if (!busy) status();
    controls(busy);
  };
  el("login").onsubmit = event => {
    event.preventDefault();
    if (busy || el("loginButton").disabled) return;
    if (step === "address") return move("method");
    run(async () => {
      if (step === "method" || step === "password") {
        usePassword = step === "password";
        const result = await call("beginLogin", {email:email.value.trim(), method:usePassword ? "password" : "email"});
        if (result.step === "email") {
          move("email");
          if (result.uncertain) status("deliveryUnconfirmed");
          return;
        }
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
    });
  };
  return {controls,reset};
}
