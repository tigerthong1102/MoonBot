(() => {
  const decode = new TextDecoder();
  const encode = new TextEncoder();
  const inflate = async bytes => new Uint8Array(await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
  ).arrayBuffer());
  const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

  function route(tag) {
    const [base, ...parts] = tag.toLowerCase().replaceAll("_", "-").split("-");
    const extension = parts.findIndex(s => s.length === 1);
    const rest = extension < 0 ? parts : parts.slice(0, extension);
    const first = rest[0];
    if (base === "zh") {
      if (first === "yue") return "yue";
      if (rest.includes("hans")) return "zh";
      return rest.some(x => ["tw", "hk", "mo", "hant"].includes(x)) ? "zh-tw" : "zh";
    }
    if (base === "ar") {
      const region = rest.find(x => x.length === 2);
      if (parts[0] === "x" && ["levant", "gulf"].includes(parts[1])) return "ar-x-" + parts[1];
      if (["eg", "iq", "ma", "dz", "tn", "ly", "sd", "ye", "mr"].includes(region)) return "ar-" + region;
      if (["lb", "jo", "ps", "sy"].includes(region) || first === "levantine") return "ar-x-levant";
      if (["ae", "kw", "qa", "bh", "om", "sa"].includes(region) || first === "gulf") return "ar-x-gulf";
    }
    if (base === "ku") return ["arab", "sorani"].includes(first) ? "ckb" : "kmr";
    if (base === "uz") {
      if (first === "cyrl") return "uz-cyrl";
      if (parts.join("-") === "x-ru" || parts.join("-") === "latin-russian") return "uz-x-ru";
      if (rest.includes("af") || first === "arab") return "";
    }
    if ((base === "pa" && (rest.includes("pk") || first === "arab"))
        || (base === "mn" && (first === "mong" || rest.includes("cn")))
        || (base === "az" && (first === "arab" || rest.includes("ir")))) return "";
    if (base === "sr" && first === "latn") return "sr-latn";
    if (base === "ja" && ["kana", "hira"].includes(first)) return "ja-" + first;
    if (["hi", "mr"].includes(base) && first === "deva") return base + "-deva";
    if (base === "pt") return "pt-br";
    if (base === "no") return first === "nynorsk" || rest.includes("ny") ? "nn" : "nb";
    return base === "iw" ? "he" : base === "in" ? "id" : base;
  }

  // Some decoders append a Latin full stop after an existing sentence terminator.
  // Only touch a single trailing dot. Preserve ellipses and dots inside tokens.
  function formatTranscript(text) {
    return text.replace(/([。।])\.(?=\s|$)/gu, "$1");
  }

  async function create(wasm, vad, model, language) {
    const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
    const x = instance.exports;
    if (x.tinyasr_version() !== 10) throw Error("TinyASR API");
    const alloc = n => {
      const p = x.tinyasr_alloc(n);
      if (!p) throw Error("TinyASR memory");
      return p;
    };
    const copy = b => {
      const p = alloc(b.length);
      new Uint8Array(x.memory.buffer, p, b.length).set(b);
      return p;
    };
    const unpack = async compressed => {
      const b = await inflate(compressed);
      return [copy(b), b.length];
    };
    const net = await unpack(model);
    const detector = await unpack(vad);
    const m = x.tinyasr_load(...net, ...detector, 0, 0);
    x.tinyasr_dealloc(...net);
    x.tinyasr_dealloc(...detector);
    if (!m) throw Error("TinyASR model");
    const string = s => copy(encode.encode(s + "\0"));
    const session = x.tinyasr_session_new(m, string(language), x.tinyasr_clock(), 4, 0, 0, 0);
    if (!session) throw Error("TinyASR language");
    if (language === "vi") {
      x.tinyasr_session_set_context(session, string("StartupBot GitHub ChatGPT TinyASR"), 0, 0, 0);
    }
    const buffer = alloc(16384 * 4);
    let committed = "", pending = "", displayed = "", done = false;
    function append(left, words) {
      for (const w of words) left += (left && !w.join ? " " : "") + w.text;
      return left;
    }
    function events(pointer) {
      if (!pointer) throw Error("TinyASR decode");
      const memory = new Uint8Array(x.memory.buffer, pointer);
      const previous = pending || committed;
      for (const e of JSON.parse(decode.decode(memory.subarray(0, memory.indexOf(0))))) {
        if (e.type === "commit" || e.type === "replace") {
          committed = append(e.type === "replace" ? "" : committed, e.words);
          pending = "";
        } else if (e.type === "partial") {
          pending = append(append(committed, e.open), e.tail);
        }
      }
      const next = pending || committed;
      if (previous !== next) displayed = formatTranscript(next);
      return displayed;
    }
    return {
      push(pcm) {
        if (done || pcm.length > 16384) throw Error("TinyASR frame");
        new Float32Array(x.memory.buffer, buffer, pcm.length).set(pcm);
        return events(x.tinyasr_session_push(session, buffer, pcm.length));
      },
      finish() {
        if (done) throw Error("TinyASR stopped");
        done = true;
        events(x.tinyasr_session_finish(session));
        x.tinyasr_session_free(session);
        x.tinyasr_free(m);
        return formatTranscript(committed);
      }
    };
  }

  // The native clients send verified, bundled code and model bytes to a network-disabled page.
  const assets = [];
  let session, state = "loading";
  globalThis.TinyASR = {
    route, create, formatTranscript,
    part(index, length, offset, chunk) {
      if (!offset) assets[index] = new Uint8Array(length);
      assets[index].set(bytes(chunk), offset);
    },
    start(language) {
      create(...assets, language).then(result => {
        session = result;
        state = "ready";
      }).catch(() => { state = "failed"; });
      assets.length = 0;
    },
    status: () => state,
    audio(chunk) {
      const input = new Int16Array(bytes(chunk).buffer);
      return session.push(Float32Array.from(input, sample => sample / 32768));
    },
    finish: () => session.finish()
  };
})();
