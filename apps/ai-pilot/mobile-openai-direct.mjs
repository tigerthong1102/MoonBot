import { digest, Fault } from "./ledger.mjs";

const endpoint = "https://api.openai.com/v1/chat/completions";
const invalid = () => { throw new Fault(409, "openai_direct_unavailable"); };
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const identifier = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const only = (object, keys) => object && typeof object === "object" && !Array.isArray(object)
  && Object.keys(object).every(key => keys.includes(key));

function parseEvent(data) {
  try {
    return JSON.parse(data,(key,value,context) => {
      if ((key === "index" || key.endsWith("_tokens")) && typeof value === "number" &&
          (!count(value) || context?.source !== String(value))) invalid();
      return value;
    });
  } catch { invalid(); }
}

function prepare(config, turn, messages) {
  if (!only(config,["enabled","model","maxOutput","policyHash"]) || config.enabled !== true ||
      !only(turn, ["owner","sessionProof","keyHash","thread","id","provider","payer","model"]) ||
      turn.provider !== "openai-direct" || turn.payer !== "personal" ||
      ![turn.owner,turn.thread,turn.id,turn.model].every(identifier) || !hash(turn.sessionProof) || !hash(turn.keyHash)) invalid();
  const {model,maxOutput,policyHash} = config;
  if (turn.model !== model || !hash(policyHash) || !count(maxOutput) || maxOutput < 1 || maxOutput > 4096) invalid();
  if (!Array.isArray(messages) || !messages.length || messages.length > 18 || messages.at(-1)?.role !== "user") invalid();
  let bytes = 0;
  const text = Array.from(messages,(message,index) => {
    if (!only(message,["role","content"])) invalid();
    const {role,content} = message;
    if (!(role === "user" || role === "assistant" || (index === 0 && role === "system")) ||
        typeof content !== "string" || !content || content.length > 32768 || !content.isWellFormed()) invalid();
    bytes += Buffer.byteLength(content);
    if (bytes > 32768) invalid();
    return {role,content};
  });
  const body = JSON.stringify({model,messages:text,max_completion_tokens:maxOutput,service_tier:"default",store:false,
    stream:true,stream_options:{include_usage:true},safety_identifier:digest(turn.owner)});
  const fingerprint = digest(JSON.stringify(["openai-direct-v1",endpoint,turn.provider,turn.payer,turn.owner,
    turn.sessionProof,turn.keyHash,turn.thread,turn.id,policyHash,body]));
  return Object.freeze({endpoint,body,fingerprint});
}

export function openAITextFingerprint(config, turn, messages) {
  return prepare(config,turn,messages).fingerprint;
}

export function openAITextContract(config, current, messages, admittedFingerprint, observeEvidence = () => {}) {
  const request = prepare(config,current,messages);
  if (request.fingerprint !== admittedFingerprint) invalid();
  const model = current.model, maxOutput = config.maxOutput;
  let generation, finish, usage, closed = false, bytes = 0, answerBytes = 0;

  function accept(data) {
    if (closed) invalid();
    closed = true;
    if (typeof data !== "string" || (bytes += Buffer.byteLength(data)) > 2 * 1024 * 1024) invalid();
    if (data === "[DONE]") {
      if (!finish || !usage) invalid();
      return {kind:"complete",fingerprint:request.fingerprint,generation,finish,usage,billing:"unverified"};
    }
    let event;
    try {
      event = parseEvent(data);
    } catch (error) {
      observeEvidence({generation,invalid:true,hash:digest(data)});
      throw error;
    }
    const observation = () => ({
      generation:identifier(event?.id) ? event.id : null,hash:digest(data),
      model:identifier(event?.model) ? event.model : null,
      tier:identifier(event?.service_tier) ? event.service_tier : null,
      input:count(event?.usage?.prompt_tokens) ? event.usage.prompt_tokens : null,
      output:count(event?.usage?.completion_tokens) ? event.usage.completion_tokens : null
    });
    let result;
    try {
      result = acceptEvent(event);
    } catch (error) {
      observeEvidence({...observation(),invalid:true});
      throw error;
    }
    if (result.kind === "usage") observeEvidence({...observation(),usage});
    return result;
  }

  function acceptEvent(event) {
    if (usage || event?.object !== "chat.completion.chunk" || event.error != null || (event.service_tier != null && event.service_tier !== "default") ||
        !identifier(event.id) || (generation && generation !== event.id) || event.model !== model ||
        !Array.isArray(event.choices)) invalid();
    generation = event.id;
    if (finish) {
      if (event.choices.length !== 0) invalid();
      const u = event.usage;
      if (!only(u,["prompt_tokens","completion_tokens","total_tokens","prompt_tokens_details","completion_tokens_details","cost"])) invalid();
      const input = u.prompt_tokens, output = u.completion_tokens;
      const prompt = u.prompt_tokens_details, completion = u.completion_tokens_details;
      if ((prompt != null && !only(prompt,["cached_tokens","audio_tokens"])) ||
          (completion != null && !only(completion,["reasoning_tokens","audio_tokens","accepted_prediction_tokens","rejected_prediction_tokens"]))) invalid();
      for (const unsupported of [prompt?.audio_tokens,completion?.audio_tokens,
        completion?.accepted_prediction_tokens,completion?.rejected_prediction_tokens]) {
        if (unsupported != null && unsupported !== 0) invalid();
      }
      const cached = prompt?.cached_tokens ?? null;
      const reasoning = completion?.reasoning_tokens ?? null;
      if (![input,output,u.total_tokens].every(count) || input + output !== u.total_tokens || output > maxOutput ||
          (cached !== null && (!count(cached) || cached > input)) ||
          (reasoning !== null && (!count(reasoning) || reasoning > output))) invalid();
      usage = {input,output,cached,reasoning};
      closed = false;
      return {kind:"usage"};
    }
    if (event.usage != null || event.choices.length !== 1) invalid();
    const choice = event.choices[0], delta = choice?.delta;
    if (choice?.index !== 0 || !only(delta,["role","content","refusal","function_call","tool_calls"]) ||
        delta.function_call != null || delta.tool_calls != null ||
        (delta.role !== undefined && delta.role !== "assistant") || delta.refusal != null ||
        ![null,"stop","length"].includes(choice.finish_reason)) invalid();
    const text = delta.content ?? "";
    if (typeof text !== "string" || !text.isWellFormed() || (answerBytes += Buffer.byteLength(text)) > 128 * 1024) invalid();
    finish = choice.finish_reason;
    closed = false;
    return {kind:"delta",generation,text};
  }

  return Object.freeze({request,accept});
}
