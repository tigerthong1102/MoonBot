import {liveCatalog} from '../../apps/ai-pilot/commercial/live-routes.mjs';
import {smartAuto} from '../../apps/ai-pilot/commercial/pass-chat.mjs';
export const directory=Object.freeze(["moonshotai/kimi-k3.2-flash","tencent/hy4.1-flash","tencent/hy4.1-flash:tee","openai/gpt-6.2-cyber","anthropic/claude-opus-5.6","anthropic/claude-opus-5.6:batch","anthropic/claude-sonnet-5.6","anthropic/claude-sonnet-5.6:batch","subquadratic/subq-savant-1.5","prime-intellect/intellect-4","prime-intellect/intellect-4:free","meta/muse-glimmer-1.5","meta/muse-glimmer-1.5:tee","~google/gemini-helium-latest","google/gemini-helium","google/gemini-helium:batch","mistralai/mistral-5-flash","mistralai/mistral-5-nano","nex-agi/nex-ic","google/lyria-4","juice/juice-1","scaledown/toolcall-fast","deepseek/deepseek-v4.1-flash-1214","deepseek/deepseek-v4.1-flash-1214:batch","deepseek/deepseek-v4.1-flash-1214:tee","openai/gpt-6.3-astra","openai/gpt-6.3-astra:batch","google/gemini-nano-banana-3","google/gemini-nano-banana-3:batch","meta/muse-ember-1.1","qwen/qwen4-35b-a3b","qwen/qwen4-35b-a3b:batch","qwen/qwen4-35b-a3b:tee","minimax/minimax-m4","~recursive/flint-latest:free","recursive/flint-v1.1:free","z-ai/glm-5.4","amazon/ergo-1.0","amazon/ergo-1.0:batch","amazon/ergo-1.0:tee","scaledown/toolcall:free","~google/gemini-carbon-latest","~google/gemini-neon-latest","~moonshotai/kimi-pro-latest","~moonshotai/kimi-pro-latest:tee","stepfun/step-5","inclusionai/lingsante-3.1-air-vl","inclusionai/ling-3.2-air","upstage/solar-mini-4-5","upstage/solar-pro-4-contributor","xiaomi/mimo-v2.6-flash-mopd","thinkingmachines/inkling-2-mini","thinkingmachines/inkling-2-mini:tee","radixark/daisyrose-27b","mistralai/pixtral-large-2502","google/gemini-4-neon","google/gemini-4-neon:batch","openai/gpt-6.2-astra-pro","openai/gpt-6.2-astra-pro:batch","openai/gpt-6.2-astra","openai/gpt-6.2-astra:batch","openai/gpt-6.2-sol-pro","openai/gpt-6.2-sol-pro:batch","openai/gpt-6.2-sol","openai/gpt-6.2-sol:batch","tencent/hy4-flash","qwen/qwen4-max","inclusionai/ling-3.2-flash","google/gemini-4-hydrogen","google/gemini-4-hydrogen:batch","baidu/ernie-5.5-flash-preview","baidu/ernie-light-dt-1.0-intl","google/gemini-4-carbon","google/gemini-4-carbon:batch","thinkingmachines/inkling-2-small","thinkingmachines/inkling-2-small:tee","anthropic/claude-fable-5.2","anthropic/claude-fable-5.2:batch","meta/muse-ember","anthropic/claude-mythos-5.2","liquid/lfm-3-1.7b","liquid/lfm-3-1.7b:free","google/gemini-omni-1.2-flash","kt/midm-k-3.0-pro","google/gemini-omni-1.1-flash","ricursiveai/ripple-65b-preview","tencent/hy4","motif-technologies/motif-3","z-ai/glm-5.3-flashx-legal","openai/gpt-5.6-cyber","anthropic/claude-mythos-5","anthropic/claude-mythos-5.1","particle-ai/particle-1","particle-ai/particle-1:free","openai/gpt-6.1-terra-pro","openai/gpt-6.1-terra-pro:batch","openai/gpt-6.1-terra","openai/gpt-6.1-terra:batch","moonshotai/kimi-k3.1-pro","moonshotai/kimi-k3.1-pro:batch","moonshotai/kimi-k3.1-pro:tee","minimax/minimax-m3.1-flash","deepseek/deepseek-v4.1-flash-1017","deepseek/deepseek-v4.1-flash-1017:batch","deepseek/deepseek-v4.1-flash-1017:tee","elorian/glimpse","reflection/beam-1.0-501b-a23b","prism-ml/ternary-bonsai-2-9b","meta/muse-spark-open","nvidia/nemotron-3.5-super-vl","nvidia/nemotron-3.5-super-vl:free","~unbiased/pareto-latest","liquid/lfm-2.5-24b-a2b","google/gemini-4-argon","google/gemini-4-argon:batch","scaledown/summarize","scaledown/extract","meta/muse-wonder","anthropic/claude-haiku-5.5","anthropic/claude-haiku-5.5:batch","google/gemini-nano-banana-2.1","google/gemini-nano-banana-2.1:batch","mistralai/mistral-large-4-0","inclusionai/ling-3.1-flash","openai/gpt-6.1-sol-pro","openai/gpt-6.1-sol-pro:batch","openai/gpt-6.1-sol","openai/gpt-6.1-sol:batch","anthropic/claude-sonnet-5.5","anthropic/claude-sonnet-5.5:batch","perceptron/perceptron-mk1.5","fireworks/ember-1","z-ai/glm-5.3-prime","qwen/qwen3.8-max-prime","aion-labs/aion-3.5-mini","aion-labs/aion-3.5","cohere/command-a-plus","openai/gpt-6-luna-pro","openai/gpt-6-luna-pro:batch","openai/gpt-6-luna","openai/gpt-6-luna:batch","openai/gpt-6-sol-pro","openai/gpt-6-sol-pro:batch","openai/gpt-6-sol","openai/gpt-6-sol:batch","anthropic/claude-opus-5.5","anthropic/claude-opus-5.5:batch","xiaomi/mimo-v2.6-pro-ultraspeed","xiaomi/mimo-v2.6-flash","xiaomi/mimo-v2.6-pro","x-ai/grok-4.7","x-ai/grok-4.7:batch","qwen/qwen3.8-omni-flash","prism-ml/ternary-bonsai-2-27b","z-ai/glm-5.3-flashx","~deepseek/deepseek-pro-latest","~deepseek/deepseek-flash-latest","~deepseek/deepseek-flash-latest:tee","inference-net/schematron-v2-turbo","inference-net/schematron-v2-small","~openai/gpt-astra-latest","~openai/gpt-sol-latest","~openai/gpt-terra-latest","~openai/gpt-luna-latest","sakana/fugu-ultra-v2","sakana/fugu-max","deepseek/deepseek-v4.1-flash","deepseek/deepseek-v4.1-flash:batch","openai/gpt-6-astra","openai/gpt-6-astra:batch","openai/gpt-6-astra-pro","openai/gpt-6-astra-pro:batch","qwen/qwen3.8-max-0902","qwen/qwen3.8-max-0902:batch","meta/muse-spark-1.3","google/gemini-3.8-flash","google/gemini-3.8-flash:batch","anthropic/claude-fable-5.1","anthropic/claude-fable-5.1:batch","ibm-granite/granite-4.2-8b","~z-ai/glm-flash-latest","~z-ai/glm-flash-latest:tee","qwen/qwen3.8-flash","z-ai/glm-5.3-flash","z-ai/glm-5.3-flash:batch","z-ai/glm-5.3-flash:tee","deepseek/deepseek-v4-flash-vision-exp","tencent/hy-mt2-1.8b","tencent/hy-mt2-30b-a3b","~z-ai/glm-latest","~z-ai/glm-latest:free","~z-ai/glm-latest:tee","tencent/hy-mt2-7b","z-ai/glm-5.3","z-ai/glm-5.3:batch","z-ai/glm-5.3:free","z-ai/glm-5.3:tee","qwen/qwen3.8-27b","qwen/qwen3.8-27b:batch","qwen/qwen3.8-27b:tee","google/gemini-3.7-flash","google/gemini-3.7-flash:batch","bytedance-seed/seed-2-1-turbo","qwen/qwen3.8-2.4t-a95b","deepseek/deepseek-v4-pro-0813","x-ai/grok-4.6","x-ai/grok-4.6:batch","nvidia/nemotron-3.5-lightning","nvidia/nemotron-3.5-lightning:free","sakana/sakana-namazu","upstage/solar-pro4","meta/muse-glimmer-30b","meta/muse-glimmer-30b:batch","meta/muse-spark-1.2","~deepseek/deepseek-v4-flash-latest","deepseek/deepseek-v4-flash-0731","deepseek/deepseek-v4-flash-0731:batch","thinkingmachines/inkling-small:batch","qwen/qwen3.7-flash","anthropic/claude-opus-5","anthropic/claude-opus-5:batch","google/gemini-3.6-flash","google/gemini-3.6-flash:batch","google/gemini-3.5-flash-lite","google/gemini-3.5-flash-lite:batch","thinkingmachines/inkling","moonshotai/kimi-k3","moonshotai/kimi-k3:batch","meta/muse-spark-1.1","openai/gpt-5.6-luna-pro","openai/gpt-5.6-luna-pro:batch","openai/gpt-5.6-luna","openai/gpt-5.6-luna:batch","openai/gpt-5.6-terra-pro","openai/gpt-5.6-terra-pro:batch","openai/gpt-5.6-terra","openai/gpt-5.6-terra:batch","openai/gpt-5.6-sol-pro","openai/gpt-5.6-sol-pro:batch","openai/gpt-5.6-sol","openai/gpt-5.6-sol:batch","x-ai/grok-4.5","~x-ai/grok-latest","aion-labs/aion-3.0-mini","aion-labs/aion-3.0","anthropic/claude-sonnet-5","anthropic/claude-sonnet-5:batch","google/gemini-3.1-flash-lite-image","google/gemini-3.1-flash-lite-image:batch","sakana/fugu-ultra","google/gemini-3.1-flash-image","google/gemini-3-pro-image","z-ai/glm-5.2","moonshotai/kimi-k2.7-code","~anthropic/claude-fable-latest","anthropic/claude-fable-5","anthropic/claude-fable-5:batch","nvidia/nemotron-3-ultra-550b-a55b","nvidia/nemotron-3-ultra-550b-a55b:free","qwen/qwen3.7-plus","qwen/qwen3.7-plus:batch","minimax/minimax-m3","minimax/minimax-m3:batch","stepfun/step-3.7-flash","anthropic/claude-opus-4.8","anthropic/claude-opus-4.8:batch","qwen/qwen3.7-max","google/gemini-3.5-flash","google/gemini-3.5-flash:batch","perceptron/perceptron-mk1","google/gemini-3.1-flash-lite","google/gemini-3.1-flash-lite:batch","openai/gpt-chat-latest","x-ai/grok-4.3","x-ai/grok-4.3:batch","mistralai/mistral-medium-3-5","mistralai/mistral-medium-3-5:batch","nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free","~anthropic/claude-haiku-latest","~openai/gpt-mini-latest","~google/gemini-pro-latest","~moonshotai/kimi-latest","~google/gemini-flash-latest","~anthropic/claude-sonnet-latest","qwen/qwen3.5-plus-20260420","qwen/qwen3.6-flash","qwen/qwen3.6-35b-a3b","qwen/qwen3.6-27b","qwen/qwen3.6-27b:tee","openai/gpt-5.5-pro","openai/gpt-5.5-pro:batch","openai/gpt-5.5","openai/gpt-5.5:batch","deepseek/deepseek-v4-pro","deepseek/deepseek-v4-flash","openai/gpt-5.4-image-2","~anthropic/claude-opus-latest","moonshotai/kimi-k2.6","anthropic/claude-opus-4.7","anthropic/claude-opus-4.7:batch","z-ai/glm-5.1","z-ai/glm-5.1:tee","google/gemma-4-26b-a4b-it","google/gemma-4-26b-a4b-it:free","google/gemma-4-26b-a4b-it:tee","google/gemma-4-31b-it","google/gemma-4-31b-it:free","google/gemma-4-31b-it:tee","qwen/qwen3.6-plus","z-ai/glm-5v-turbo","x-ai/grok-4.20-multi-agent","x-ai/grok-4.20","google/lyria-3-pro-preview","google/lyria-3-clip-preview","rekaai/reka-edge","minimax/minimax-m2.7","openai/gpt-5.4-nano","openai/gpt-5.4-nano:batch","openai/gpt-5.4-mini","openai/gpt-5.4-mini:batch","mistralai/mistral-small-2603","mistralai/mistral-small-2603:batch","nvidia/nemotron-3-super-120b-a12b","bytedance-seed/seed-2.0-lite","qwen/qwen3.5-9b","openai/gpt-5.4-pro","openai/gpt-5.4-pro:batch","openai/gpt-5.4","openai/gpt-5.4:batch","bytedance-seed/seed-2.0-mini","qwen/qwen3.5-35b-a3b","qwen/qwen3.5-27b","qwen/qwen3.5-27b:tee","qwen/qwen3.5-122b-a10b","qwen/qwen3.5-flash-02-23","google/gemini-3.1-pro-preview-customtools","openai/gpt-5.3-codex","aion-labs/aion-2.0","google/gemini-3.1-pro-preview","google/gemini-3.1-pro-preview:batch","anthropic/claude-sonnet-4.6","anthropic/claude-sonnet-4.6:batch","qwen/qwen3.5-plus-02-15","qwen/qwen3.5-397b-a17b","minimax/minimax-m2.5","z-ai/glm-5","anthropic/claude-opus-4.6","anthropic/claude-opus-4.6:batch","qwen/qwen3-coder-next","qwen/qwen3-coder-next:tee","moonshotai/kimi-k2.5","writer/palmyra-x5","openai/gpt-audio","openai/gpt-audio-mini","z-ai/glm-4.7-flash","openai/gpt-5.2-codex","z-ai/glm-4.7","google/gemini-3-flash-preview","google/gemini-3-flash-preview:batch","openai/gpt-5.2-chat","openai/gpt-5.2-pro","openai/gpt-5.2-pro:batch","openai/gpt-5.2","openai/gpt-5.2:batch","relace/relace-search","z-ai/glm-4.6v","openai/gpt-5.1-codex-max","amazon/nova-2-lite-v1","mistralai/ministral-14b-2512","mistralai/ministral-8b-2512","mistralai/ministral-8b-2512:batch","mistralai/ministral-3b-2512","mistralai/mistral-large-2512","mistralai/mistral-large-2512:batch","deepseek/deepseek-v3.2","deepseek/deepseek-v3.2:tee","anthropic/claude-opus-4.5","anthropic/claude-opus-4.5:batch","openai/gpt-5.1","openai/gpt-5.1:batch","openai/gpt-5.1-codex","openai/gpt-5.1-codex-mini","perplexity/sonar-pro-search","mistralai/voxtral-small-24b-2507","openai/gpt-oss-safeguard-20b","anthropic/claude-haiku-4.5","anthropic/claude-haiku-4.5:batch","qwen/qwen3-vl-8b-instruct","google/gemini-2.5-flash-image","qwen/qwen3-vl-30b-a3b-instruct","qwen/qwen3-vl-30b-a3b-instruct:tee","z-ai/glm-4.6","anthropic/claude-sonnet-4.5","deepseek/deepseek-v3.2-exp","thedrummer/cydonia-24b-v4.1","relace/relace-apply-3","qwen/qwen3-vl-235b-a22b-instruct","deepseek/deepseek-v3.1-terminus","qwen/qwen3-coder-flash","qwen/qwen3-next-80b-a3b-instruct","deepseek/deepseek-chat-v3.1","openai/gpt-5","openai/gpt-5-mini","openai/gpt-5-nano","openai/gpt-oss-120b","openai/gpt-oss-120b:batch","openai/gpt-oss-120b:tee","openai/gpt-oss-20b","openai/gpt-oss-20b:batch","anthropic/claude-opus-4.1","mistralai/codestral-2508","mistralai/codestral-2508:batch","qwen/qwen3-coder-30b-a3b-instruct","qwen/qwen3-30b-a3b-instruct-2507","qwen/qwen3-30b-a3b-instruct-2507:tee","z-ai/glm-4.5-air","qwen/qwen3-coder","bytedance/ui-tars-1.5-7b","google/gemini-2.5-flash-lite","qwen/qwen3-235b-a22b-2507","cognitivecomputations/dolphin-mistral-24b-venice-edition","tngtech/deepseek-r1t2-chimera","morph/morph-v3-large","morph/morph-v3-large:batch","morph/morph-v3-fast","mistralai/mistral-small-3.2-24b-instruct","deepseek/deepseek-r1-0528","meta-llama/llama-guard-4-12b","qwen/qwen3-30b-a3b","qwen/qwen3-14b","qwen/qwen3-32b","openai/gpt-4.1","openai/gpt-4.1:batch","openai/gpt-4.1-mini","openai/gpt-4.1-mini:batch","openai/gpt-4.1-nano","meta-llama/llama-4-maverick","meta-llama/llama-4-scout","deepseek/deepseek-chat-v3-0324","mistralai/mistral-small-3.1-24b-instruct","google/gemma-3-4b-it","google/gemma-3-12b-it","cohere/command-a","rekaai/reka-flash-3","google/gemma-3-27b-it","thedrummer/skyfall-36b-v2","perplexity/sonar-reasoning-pro","perplexity/sonar-pro","perplexity/sonar-deep-research","aion-labs/aion-rp-llama-3.1-8b","qwen/qwen2.5-vl-72b-instruct","qwen/qwen-plus","mistralai/mistral-small-24b-instruct-2501","perplexity/sonar","microsoft/phi-4","deepseek/deepseek-chat","cohere/command-r7b-12-2024","meta-llama/llama-3.3-70b-instruct","amazon/nova-lite-v1","amazon/nova-micro-v1","amazon/nova-pro-v1","openai/gpt-4o-2024-11-20","qwen/qwen-2.5-coder-32b-instruct","thedrummer/unslopnemo-12b","meta-llama/llama-3.2-3b-instruct","qwen/qwen-2.5-72b-instruct","cohere/command-r-08-2024","cohere/command-r-plus-08-2024","sao10k/l3-lunaris-8b","openai/gpt-4o-2024-08-06","meta-llama/llama-3.1-70b-instruct","meta-llama/llama-3.1-8b-instruct","mistralai/mistral-nemo","mistralai/mistral-nemo:tee","openai/gpt-4o-mini","openai/gpt-4o-mini-2024-07-18","openai/gpt-4o-mini:batch","google/gemma-2-27b-it","openai/gpt-4o","openai/gpt-4o-2024-05-13","openai/gpt-4o:batch","gryphe/mythomax-l2-13b","openrouter/auto","openrouter/auto-code","typesafe/jev-router","nvidia/switchyard","openrouter/auto-beta","openrouter/fusion","openrouter/pareto-code","openrouter/free","openrouter/bodybuilder"]);
export const reviewed=Object.freeze([
  Object.freeze({"id":"openai/gpt-6-luna","pin":"openai/gpt-6-luna-20260922","tag":"openai","input":0.125,"output":0.5,"provider":"OpenAI","prompt":0.1,"completion":0.5}),
  Object.freeze({"id":"openai/gpt-6.3-astra","pin":"openai/gpt-6.3-astra-20261211","tag":"openai","input":10,"output":40,"provider":"OpenAI","prompt":8,"completion":40}),
  Object.freeze({"id":"anthropic/claude-opus-5.6","pin":"anthropic/claude-opus-5.6-20261221","tag":"anthropic","input":8,"output":20,"provider":"Anthropic","prompt":4,"completion":20}),
  Object.freeze({"id":"deepseek/deepseek-v4-pro-0813","pin":"deepseek/deepseek-v4-pro-20260813","tag":"alibaba/us-east-1","input":1.32,"output":3.96,"provider":"Alibaba","prompt":1.32,"completion":3.96}),
  Object.freeze({"id":"qwen/qwen4-max","pin":"qwen/qwen4-max-20261115","tag":"alibaba/us-east-1","input":1.78125,"output":4.275,"provider":"Alibaba","prompt":1.425,"completion":4.275}),
  Object.freeze({"id":"openai/gpt-6.2-sol","pin":"openai/gpt-6.2-sol-20261117","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"openai/gpt-6.1-terra","pin":"openai/gpt-6.1-terra-20261026","tag":"openai","input":1.25,"output":5,"provider":"OpenAI","prompt":1,"completion":5}),
  Object.freeze({"id":"openai/gpt-6.2-astra","pin":"openai/gpt-6.2-astra-20261117","tag":"openai","input":10,"output":40,"provider":"OpenAI","prompt":8,"completion":40}),
  Object.freeze({"id":"openai/gpt-6-sol","pin":"openai/gpt-6-sol-20260922","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"openai/gpt-4.1-mini","pin":"openai/gpt-4.1-mini-2025-04-14","tag":"openai","input":0.4,"output":1.6,"provider":"OpenAI","prompt":0.4,"completion":1.6}),
  Object.freeze({"id":"anthropic/claude-sonnet-5.6","pin":"anthropic/claude-sonnet-5.6-20261221","tag":"anthropic","input":4,"output":10,"provider":"Anthropic","prompt":2,"completion":10}),
  Object.freeze({"id":"anthropic/claude-haiku-5.5","pin":"anthropic/claude-haiku-5.5-20261007","tag":"anthropic","input":0.2,"output":0.5,"provider":"Anthropic","prompt":0.1,"completion":0.5}),
  Object.freeze({"id":"google/gemini-4-neon","pin":"google/gemini-4-neon-20261118","tag":"google-ai-studio/flex","input":3,"output":30,"provider":"Google AI Studio","prompt":3,"completion":15}),
  Object.freeze({"id":"google/gemini-4-carbon","pin":"google/gemini-4-carbon-20261110","tag":"google-ai-studio/flex","input":4,"output":40,"provider":"Google AI Studio","prompt":4,"completion":20}),
  Object.freeze({"id":"google/gemini-4-argon","pin":"google/gemini-4-argon-20261013","tag":"google-vertex/global","input":4,"output":40,"provider":"Google","prompt":4,"completion":20}),
  Object.freeze({"id":"google/gemini-4-hydrogen","pin":"google/gemini-4-hydrogen-20261112","tag":"google-ai-studio/flex","input":1.5,"output":15,"provider":"Google AI Studio","prompt":1.5,"completion":7.5}),
  Object.freeze({"id":"google/gemini-3.8-flash","pin":"google/gemini-3.8-flash-20260902","tag":"google-ai-studio/flex","input":0.825,"output":8.25,"provider":"Google AI Studio","prompt":0.825,"completion":4.125}),
  Object.freeze({"id":"google/gemini-helium","pin":"google/gemini-helium-20261218","tag":"google-ai-studio/flex","input":1.5,"output":15,"provider":"Google AI Studio","prompt":1.5,"completion":7.5}),
  Object.freeze({"id":"google/gemini-3.5-flash-lite","pin":"google/gemini-3.5-flash-lite-20260721","tag":"google-ai-studio/flex","input":0.3,"output":5,"provider":"Google AI Studio","prompt":0.3,"completion":2.5}),
  Object.freeze({"id":"mistralai/mistral-large-4-0","pin":"mistralai/mistral-large-4-0-20261006","tag":"mistral/zdr","input":0.7,"output":2.1,"provider":"Mistral","prompt":0.7,"completion":2.1}),
  Object.freeze({"id":"moonshotai/kimi-k3.2-flash","pin":"moonshotai/kimi-k3.2-flash-20261221","tag":"moonshotai","input":0.3,"output":1.2,"provider":"Moonshot AI","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"x-ai/grok-4.6","pin":"x-ai/grok-4.6-20260810","tag":"xai/zdr","input":2,"output":6,"provider":"xAI","prompt":2,"completion":6}),
  Object.freeze({"id":"tencent/hy4.1-flash","pin":"tencent/hy4.1-flash-20261224","tag":"tencent/fp8","input":0.035,"output":0.1405,"provider":"Tencent","prompt":0.035,"completion":0.1405}),
  Object.freeze({"id":"subquadratic/subq-savant-1.5","pin":"subquadratic/subq-savant-1.5-20261221","tag":"subquadratic","input":0.05,"output":0.25,"provider":"Subquadratic","prompt":0.05,"completion":0.25}),
  Object.freeze({"id":"prime-intellect/intellect-4","pin":"prime-intellect/intellect-4-20261218","tag":"primeintellect/mxfp8","input":0.1,"output":0.4,"provider":"PrimeIntellect","prompt":0.1,"completion":0.4}),
  Object.freeze({"id":"meta/muse-glimmer-1.5","pin":"meta/muse-glimmer-1.5-20261218","tag":"deepinfra/fp4","input":0.3,"output":1.2,"provider":"DeepInfra","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"nex-agi/nex-ic","pin":"nex-agi/nex-ic-20261217","tag":"nex-agi/fp8","input":0.6,"output":2.4,"provider":"Nex AGI","prompt":0.6,"completion":2.4}),
  Object.freeze({"id":"scaledown/toolcall-fast","pin":"scaledown/toolcall-fast-20261215","tag":"scaledown/us","input":0.04,"output":0,"provider":"ScaleDown","prompt":0.04,"completion":0}),
  Object.freeze({"id":"deepseek/deepseek-v4.1-flash-1214","pin":"deepseek/deepseek-v4.1-flash-20261214","tag":"baidu","input":0.015,"output":0.06,"provider":"Baidu","prompt":0.015,"completion":0.06}),
  Object.freeze({"id":"google/gemini-nano-banana-3","pin":"google/gemini-nano-banana-3-20261208","tag":"google-vertex/global","input":1.5,"output":7.5,"provider":"Google","prompt":1.5,"completion":7.5}),
  Object.freeze({"id":"meta/muse-ember-1.1","pin":"meta/muse-ember-1.1-20261208","tag":"google-vertex/global","input":0.07,"output":0.35,"provider":"Google","prompt":0.07,"completion":0.35}),
  Object.freeze({"id":"qwen/qwen4-35b-a3b","pin":"qwen/qwen4-35b-a3b-20261203","tag":"venice/fp8","input":0.02,"output":0.15,"provider":"Venice","prompt":0.02,"completion":0.15}),
  Object.freeze({"id":"minimax/minimax-m4","pin":"minimax/minimax-m4-20261203","tag":"minimax","input":0.8,"output":3.1,"provider":"Minimax","prompt":0.8,"completion":3.1}),
  Object.freeze({"id":"recursive/flint-v1.1:free","pin":"recursive/flint-v1.1-20261202","tag":"recursive/bf16","input":0,"output":0,"provider":"Recursive","prompt":0,"completion":0}),
  Object.freeze({"id":"z-ai/glm-5.4","pin":"z-ai/glm-5.4-20261202","tag":"deepinfra/fp4","input":1.4,"output":4.4,"provider":"DeepInfra","prompt":1.4,"completion":4.4}),
  Object.freeze({"id":"amazon/ergo-1.0","pin":"amazon/ergo-1.0-20261201","tag":"inference-net/mxfp4","input":1,"output":3,"provider":"InferenceNet","prompt":1,"completion":3}),
  Object.freeze({"id":"stepfun/step-5","pin":"stepfun/step-5-20261130","tag":"together","input":1,"output":2.7,"provider":"Together","prompt":1,"completion":2.7}),
  Object.freeze({"id":"inclusionai/lingsante-3.1-air-vl","pin":"inclusionai/lingsante-3.1-air-vl-20261126","tag":"deepinfra/fp4","input":0.12,"output":0.36,"provider":"DeepInfra","prompt":0.12,"completion":0.36}),
  Object.freeze({"id":"inclusionai/ling-3.2-air","pin":"inclusionai/ling-3.2-air-20261125","tag":"featherless/fp8","input":0.5,"output":1,"provider":"Featherless","prompt":0.5,"completion":1}),
  Object.freeze({"id":"upstage/solar-mini-4-5","pin":"upstage/solar-mini-4-5-20261125","tag":"upstage/zdr","input":0.03,"output":0.12,"provider":"Upstage","prompt":0.03,"completion":0.12}),
  Object.freeze({"id":"upstage/solar-pro-4-contributor","pin":"upstage/solar-pro-4-contributor-20261125","tag":"upstage","input":0.09,"output":0.36,"provider":"Upstage","prompt":0.09,"completion":0.36}),
  Object.freeze({"id":"xiaomi/mimo-v2.6-flash-mopd","pin":"xiaomi/mimo-v2.6-flash-mopd-20260927","tag":"featherless/fp8","input":0.5,"output":1,"provider":"Featherless","prompt":0.5,"completion":1}),
  Object.freeze({"id":"thinkingmachines/inkling-2-mini","pin":"thinkingmachines/inkling-2-mini-20261120","tag":"darkbloom/nvfp4","input":0.02475,"output":0.099,"provider":"Darkbloom","prompt":0.02475,"completion":0.099}),
  Object.freeze({"id":"radixark/daisyrose-27b","pin":"radixark/daisyrose-27b-20261120","tag":"deepinfra/fp8","input":0.2,"output":2.5,"provider":"DeepInfra","prompt":0.2,"completion":2.5}),
  Object.freeze({"id":"mistralai/pixtral-large-2502","pin":"mistralai/pixtral-large-2502","tag":"amazon-bedrock","input":2,"output":6,"provider":"Amazon Bedrock","prompt":2,"completion":6}),
  Object.freeze({"id":"openai/gpt-6.2-astra-pro","pin":"openai/gpt-6.2-astra-pro-20261117","tag":"openai","input":10,"output":40,"provider":"OpenAI","prompt":8,"completion":40}),
  Object.freeze({"id":"openai/gpt-6.2-sol-pro","pin":"openai/gpt-6.2-sol-pro-20261117","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"inclusionai/ling-3.2-flash","pin":"inclusionai/ling-3.2-flash-20261113","tag":"deepinfra/fp4","input":0.3,"output":0.9,"provider":"DeepInfra","prompt":0.3,"completion":0.9}),
  Object.freeze({"id":"baidu/ernie-5.5-flash-preview","pin":"baidu/ernie-5.5-flash-preview-20261110","tag":"baidu","input":0.28,"output":1.13,"provider":"Baidu","prompt":0.28,"completion":1.13}),
  Object.freeze({"id":"baidu/ernie-light-dt-1.0-intl","pin":"baidu/ernie-light-dt-1.0-intl-20261110","tag":"baidu","input":1.13,"output":3.94,"provider":"Baidu","prompt":1.13,"completion":3.94}),
  Object.freeze({"id":"thinkingmachines/inkling-2-small","pin":"thinkingmachines/inkling-2-small-20261107","tag":"cerebras/fp16","input":0.19,"output":1.5,"provider":"Cerebras","prompt":0.19,"completion":1.5}),
  Object.freeze({"id":"anthropic/claude-fable-5.2","pin":"anthropic/claude-fable-5.2-20261109","tag":"anthropic","input":16,"output":40,"provider":"Anthropic","prompt":8,"completion":40}),
  Object.freeze({"id":"meta/muse-ember","pin":"meta/muse-ember-20261109","tag":"google-vertex/global","input":0.1,"output":0.5,"provider":"Google","prompt":0.1,"completion":0.5}),
  Object.freeze({"id":"liquid/lfm-3-1.7b","pin":"liquid/lfm-3-1.7b-20261106","tag":"liquid","input":0.08,"output":0.2,"provider":"Liquid","prompt":0.08,"completion":0.2}),
  Object.freeze({"id":"google/gemini-omni-1.2-flash","pin":"google/gemini-omni-1.2-flash-20261105","tag":"google-ai-studio","input":1.5,"output":9,"provider":"Google AI Studio","prompt":1.5,"completion":9}),
  Object.freeze({"id":"kt/midm-k-3.0-pro","pin":"kt/midm-k-3.0-pro","tag":"kt/nvfp4","input":0.2,"output":0.8,"provider":"KT","prompt":0.2,"completion":0.8}),
  Object.freeze({"id":"google/gemini-omni-1.1-flash","pin":"google/gemini-omni-1.1-flash-20260911","tag":"google-ai-studio","input":1.5,"output":9,"provider":"Google AI Studio","prompt":1.5,"completion":9}),
  Object.freeze({"id":"ricursiveai/ripple-65b-preview","pin":"ricursiveai/ripple-65b-preview-20261104","tag":"together","input":0.2,"output":0.6,"provider":"Together","prompt":0.2,"completion":0.6}),
  Object.freeze({"id":"tencent/hy4","pin":"tencent/hy4-20261104","tag":"tencent/fp4","input":0.417,"output":1.2505,"provider":"Tencent","prompt":0.417,"completion":1.2505}),
  Object.freeze({"id":"motif-technologies/motif-3","pin":"motif-technologies/motif-3","tag":"kt/nvfp4","input":0.3,"output":1.2,"provider":"KT","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"z-ai/glm-5.3-flashx-legal","pin":"z-ai/glm-5.3-flashx-legal-20261102","tag":"z-ai/fp8","input":0.37,"output":1.25,"provider":"Z.AI","prompt":0.37,"completion":1.25}),
  Object.freeze({"id":"particle-ai/particle-1","pin":"particle-ai/particle-1-20261027","tag":"particle-ai/fp8","input":0.07,"output":0.5,"provider":"Particle AI","prompt":0.07,"completion":0.5}),
  Object.freeze({"id":"openai/gpt-6.1-terra-pro","pin":"openai/gpt-6.1-terra-pro-20261026","tag":"openai","input":1.25,"output":5,"provider":"OpenAI","prompt":1,"completion":5}),
  Object.freeze({"id":"moonshotai/kimi-k3.1-pro","pin":"moonshotai/kimi-k3.1-pro-20261023","tag":"kt/mxfp4","input":0.3,"output":8,"provider":"KT","prompt":0.3,"completion":8}),
  Object.freeze({"id":"minimax/minimax-m3.1-flash","pin":"minimax/minimax-m3.1-flash-20261019","tag":"minimax","input":0.15,"output":0.6,"provider":"Minimax","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"deepseek/deepseek-v4.1-flash-1017","pin":"deepseek/deepseek-v4.1-flash-20261017","tag":"wafer/us","input":0.04,"output":0.3,"provider":"Wafer","prompt":0.04,"completion":0.3}),
  Object.freeze({"id":"elorian/glimpse","pin":"elorian/glimpse-20261016","tag":"together","input":0.6,"output":3,"provider":"Together","prompt":0.6,"completion":3}),
  Object.freeze({"id":"reflection/beam-1.0-501b-a23b","pin":"reflection/beam-1.0-501b-a23b-20261016","tag":"reflection","input":0.125,"output":0.4,"provider":"Reflection","prompt":0.125,"completion":0.4}),
  Object.freeze({"id":"prism-ml/ternary-bonsai-2-9b","pin":"prism-ml/ternary-bonsai-2-9b-20261015","tag":"darkbloom/int4","input":0.08,"output":0.13,"provider":"Darkbloom","prompt":0.08,"completion":0.13}),
  Object.freeze({"id":"meta/muse-spark-open","pin":"meta/muse-spark-open-20261015","tag":"modal","input":1.25,"output":4.25,"provider":"Modal","prompt":1.25,"completion":4.25}),
  Object.freeze({"id":"nvidia/nemotron-3.5-super-vl","pin":"nvidia/nemotron-3.5-super-vl-20261015","tag":"darkbloom/nvfp4","input":0.15,"output":0.47,"provider":"Darkbloom","prompt":0.15,"completion":0.47}),
  Object.freeze({"id":"liquid/lfm-2.5-24b-a2b","pin":"liquid/lfm-2.5-24b-a2b-20261012","tag":"liquid","input":0.05,"output":0.7,"provider":"Liquid","prompt":0.05,"completion":0.7}),
  Object.freeze({"id":"scaledown/summarize","pin":"scaledown/summarize-20260928","tag":"scaledown/us","input":0.04,"output":0,"provider":"ScaleDown","prompt":0.04,"completion":0}),
  Object.freeze({"id":"scaledown/extract","pin":"scaledown/extract-20260928","tag":"scaledown/us","input":0.04,"output":0,"provider":"ScaleDown","prompt":0.04,"completion":0}),
  Object.freeze({"id":"meta/muse-wonder","pin":"meta/muse-wonder-20261012","tag":"google-vertex/global","input":4,"output":20,"provider":"Google","prompt":4,"completion":20}),
  Object.freeze({"id":"google/gemini-nano-banana-2.1","pin":"google/gemini-nano-banana-2.1-20261006","tag":"google-ai-studio","input":1.5,"output":7.5,"provider":"Google AI Studio","prompt":1.5,"completion":7.5}),
  Object.freeze({"id":"inclusionai/ling-3.1-flash","pin":"inclusionai/ling-3.1-flash-20261002","tag":"antdigital/fp8","input":0.4,"output":1.2,"provider":"Ant Digital","prompt":0.4,"completion":1.2}),
  Object.freeze({"id":"openai/gpt-6.1-sol-pro","pin":"openai/gpt-6.1-sol-pro-20260929","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"openai/gpt-6.1-sol","pin":"openai/gpt-6.1-sol-20260929","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"anthropic/claude-sonnet-5.5","pin":"anthropic/claude-sonnet-5.5-20260928","tag":"anthropic","input":4,"output":10,"provider":"Anthropic","prompt":2,"completion":10}),
  Object.freeze({"id":"perceptron/perceptron-mk1.5","pin":"perceptron/perceptron-mk1.5-20260925","tag":"perceptron","input":0.15,"output":1.5,"provider":"Perceptron","prompt":0.15,"completion":1.5}),
  Object.freeze({"id":"fireworks/ember-1","pin":"fireworks/ember-1-20260923","tag":"fireworks","input":3,"output":15,"provider":"Fireworks","prompt":3,"completion":15}),
  Object.freeze({"id":"z-ai/glm-5.3-prime","pin":"z-ai/glm-5.3-prime-20260921","tag":"alibaba","input":1.68,"output":5.28,"provider":"Alibaba","prompt":1.68,"completion":5.28}),
  Object.freeze({"id":"qwen/qwen3.8-max-prime","pin":"qwen/qwen3.8-max-prime-20260923","tag":"alibaba","input":4,"output":12,"provider":"Alibaba","prompt":4,"completion":12}),
  Object.freeze({"id":"aion-labs/aion-3.5-mini","pin":"aion-labs/aion-3.5-mini-20260923","tag":"aion-labs","input":0.7,"output":1.4,"provider":"AionLabs","prompt":0.7,"completion":1.4}),
  Object.freeze({"id":"aion-labs/aion-3.5","pin":"aion-labs/aion-3.5-20260923","tag":"aion-labs","input":3,"output":6,"provider":"AionLabs","prompt":3,"completion":6}),
  Object.freeze({"id":"cohere/command-a-plus","pin":"cohere/command-a-plus-05-2026","tag":"cohere/fp8","input":0.3,"output":1.5,"provider":"Cohere","prompt":0.3,"completion":1.5}),
  Object.freeze({"id":"openai/gpt-6-luna-pro","pin":"openai/gpt-6-luna-pro-20260922","tag":"openai","input":0.125,"output":0.5,"provider":"OpenAI","prompt":0.1,"completion":0.5}),
  Object.freeze({"id":"openai/gpt-6-sol-pro","pin":"openai/gpt-6-sol-pro-20260922","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2,"completion":10}),
  Object.freeze({"id":"anthropic/claude-opus-5.5","pin":"anthropic/claude-opus-5.5-20260921","tag":"anthropic","input":8,"output":20,"provider":"Anthropic","prompt":4,"completion":20}),
  Object.freeze({"id":"xiaomi/mimo-v2.6-pro-ultraspeed","pin":"xiaomi/mimo-v2.6-pro-ultraspeed-20260921","tag":"xiaomi/fp8","input":4.35,"output":8.7,"provider":"Xiaomi","prompt":4.35,"completion":8.7}),
  Object.freeze({"id":"xiaomi/mimo-v2.6-flash","pin":"xiaomi/mimo-v2.6-flash-20260921","tag":"venice/fp8","input":0.14,"output":0.28,"provider":"Venice","prompt":0.14,"completion":0.28}),
  Object.freeze({"id":"xiaomi/mimo-v2.6-pro","pin":"xiaomi/mimo-v2.6-pro-20260921","tag":"deepinfra/fp8","input":0.435,"output":0.87,"provider":"DeepInfra","prompt":0.435,"completion":0.87}),
  Object.freeze({"id":"x-ai/grok-4.7","pin":"x-ai/grok-4.7-20260916","tag":"google-vertex/global","input":2,"output":6,"provider":"Google","prompt":2,"completion":6}),
  Object.freeze({"id":"qwen/qwen3.8-omni-flash","pin":"qwen/qwen3.8-omni-flash-20260918","tag":"alibaba","input":0.15,"output":0.47,"provider":"Alibaba","prompt":0.15,"completion":0.47}),
  Object.freeze({"id":"prism-ml/ternary-bonsai-2-27b","pin":"prism-ml/ternary-bonsai-2-27b-20260918","tag":"darkbloom/int4","input":0.075,"output":0.5,"provider":"Darkbloom","prompt":0.075,"completion":0.5}),
  Object.freeze({"id":"z-ai/glm-5.3-flashx","pin":"z-ai/glm-5.3-flashx-20260918","tag":"z-ai/fp8","input":0.37,"output":1.25,"provider":"Z.AI","prompt":0.37,"completion":1.25}),
  Object.freeze({"id":"inference-net/schematron-v2-turbo","pin":"inference-net/schematron-v2-turbo-20260902","tag":"inference-net/us","input":0.03,"output":0.15,"provider":"InferenceNet","prompt":0.03,"completion":0.15}),
  Object.freeze({"id":"inference-net/schematron-v2-small","pin":"inference-net/schematron-v2-small-20260902","tag":"inference-net/us","input":0.05,"output":0.23,"provider":"InferenceNet","prompt":0.05,"completion":0.23}),
  Object.freeze({"id":"deepseek/deepseek-v4.1-flash","pin":"deepseek/deepseek-v4.1-flash-20260910","tag":"wafer/us","input":0.05,"output":0.24,"provider":"Wafer","prompt":0.05,"completion":0.24}),
  Object.freeze({"id":"openai/gpt-6-astra","pin":"openai/gpt-6-astra-20260903","tag":"openai","input":12.5,"output":50,"provider":"OpenAI","prompt":10,"completion":50}),
  Object.freeze({"id":"openai/gpt-6-astra-pro","pin":"openai/gpt-6-astra-pro-20260903","tag":"openai","input":12.5,"output":50,"provider":"OpenAI","prompt":10,"completion":50}),
  Object.freeze({"id":"qwen/qwen3.8-max-0902","pin":"qwen/qwen3.8-max-20260902","tag":"alibaba/us-east-1","input":2.5,"output":6,"provider":"Alibaba","prompt":2,"completion":6}),
  Object.freeze({"id":"meta/muse-spark-1.3","pin":"meta/muse-spark-1.3-20260902","tag":"google-vertex/global","input":1.25,"output":4.25,"provider":"Google","prompt":1.25,"completion":4.25}),
  Object.freeze({"id":"anthropic/claude-fable-5.1","pin":"anthropic/claude-fable-5.1-20260831","tag":"anthropic","input":20,"output":50,"provider":"Anthropic","prompt":10,"completion":50}),
  Object.freeze({"id":"ibm-granite/granite-4.2-8b","pin":"ibm-granite/granite-4.2-8b-20260831","tag":"coreweave/bf16","input":0.06,"output":0.15,"provider":"CoreWeave","prompt":0.06,"completion":0.15}),
  Object.freeze({"id":"qwen/qwen3.8-flash","pin":"qwen/qwen3.8-flash-20260826","tag":"alibaba/us-east-1","input":0.2,"output":0.47,"provider":"Alibaba","prompt":0.15,"completion":0.47}),
  Object.freeze({"id":"z-ai/glm-5.3-flash","pin":"z-ai/glm-5.3-flash-20260826","tag":"wafer/us","input":0.075,"output":0.25,"provider":"Wafer","prompt":0.075,"completion":0.25}),
  Object.freeze({"id":"deepseek/deepseek-v4-flash-vision-exp","pin":"deepseek/deepseek-v4-flash-vision-exp-20260821","tag":"deepinfra/fp8","input":0.2156,"output":0.6468,"provider":"DeepInfra","prompt":0.2156,"completion":0.6468}),
  Object.freeze({"id":"tencent/hy-mt2-1.8b","pin":"tencent/hy-mt2-1.8b-20260521","tag":"tencent/fp8","input":0.044,"output":0.177,"provider":"Tencent","prompt":0.044,"completion":0.177}),
  Object.freeze({"id":"tencent/hy-mt2-30b-a3b","pin":"tencent/hy-mt2-30b-a3b-20260521","tag":"tencent/fp8","input":0.074,"output":0.295,"provider":"Tencent","prompt":0.074,"completion":0.295}),
  Object.freeze({"id":"tencent/hy-mt2-7b","pin":"tencent/hy-mt2-7b-20260521","tag":"tencent/fp8","input":0.074,"output":0.295,"provider":"Tencent","prompt":0.074,"completion":0.295}),
  Object.freeze({"id":"z-ai/glm-5.3","pin":"z-ai/glm-5.3-20260816","tag":"wafer/us","input":0.45,"output":2,"provider":"Wafer","prompt":0.45,"completion":2}),
  Object.freeze({"id":"qwen/qwen3.8-27b","pin":"qwen/qwen3.8-27b-20260814","tag":"darkbloom/fp4","input":0.06,"output":1.96,"provider":"Darkbloom","prompt":0.06,"completion":1.96}),
  Object.freeze({"id":"google/gemini-3.7-flash","pin":"google/gemini-3.7-flash-20260813","tag":"google-ai-studio","input":0.75,"output":7.5,"provider":"Google AI Studio","prompt":0.75,"completion":3.75}),
  Object.freeze({"id":"bytedance-seed/seed-2-1-turbo","pin":"bytedance-seed/seed-2-1-turbo-20260810","tag":"seed/fp8","input":0.5,"output":2.5,"provider":"Seed","prompt":0.5,"completion":2.5}),
  Object.freeze({"id":"qwen/qwen3.8-2.4t-a95b","pin":"qwen/qwen3.8-2.4t-a95b-20260812","tag":"modal","input":2,"output":6,"provider":"Modal","prompt":2,"completion":6}),
  Object.freeze({"id":"nvidia/nemotron-3.5-lightning","pin":"nvidia/nemotron-3.5-lightning-20260807","tag":"darkbloom/int4","input":0.05,"output":0.16,"provider":"Darkbloom","prompt":0.05,"completion":0.16}),
  Object.freeze({"id":"upstage/solar-pro4","pin":"upstage/solar-pro4-20260810","tag":"upstage/zdr","input":0.15,"output":0.6,"provider":"Upstage","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"meta/muse-glimmer-30b","pin":"meta/muse-glimmer-30b-20260810","tag":"deepinfra/bf16","input":0.3,"output":1.2,"provider":"DeepInfra","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"meta/muse-spark-1.2","pin":"meta/muse-spark-1.2-20260805","tag":"meta","input":1.25,"output":4.25,"provider":"Meta","prompt":1.25,"completion":4.25}),
  Object.freeze({"id":"deepseek/deepseek-v4-flash-0731","pin":"deepseek/deepseek-v4-flash-20260731","tag":"deepinfra/fp8","input":0.06,"output":0.18,"provider":"DeepInfra","prompt":0.06,"completion":0.18}),
  Object.freeze({"id":"qwen/qwen3.7-flash","pin":"qwen/qwen3.7-flash-20260727","tag":"alibaba","input":0.038,"output":0.13,"provider":"Alibaba","prompt":0.03,"completion":0.13}),
  Object.freeze({"id":"anthropic/claude-opus-5","pin":"anthropic/claude-opus-5-20260723","tag":"anthropic","input":10,"output":25,"provider":"Anthropic","prompt":5,"completion":25}),
  Object.freeze({"id":"google/gemini-3.6-flash","pin":"google/gemini-3.6-flash-20260721","tag":"google-ai-studio","input":0.75,"output":7.5,"provider":"Google AI Studio","prompt":0.75,"completion":3.75}),
  Object.freeze({"id":"thinkingmachines/inkling","pin":"thinkingmachines/inkling-20260715","tag":"modal/nvfp4","input":1.2,"output":5,"provider":"Modal","prompt":1.2,"completion":5}),
  Object.freeze({"id":"moonshotai/kimi-k3","pin":"moonshotai/kimi-k3-20260715","tag":"wafer","input":0.192,"output":15.9,"provider":"Wafer","prompt":0.192,"completion":15.9}),
  Object.freeze({"id":"meta/muse-spark-1.1","pin":"meta/muse-spark-1.1-20260709","tag":"meta","input":1.25,"output":4.25,"provider":"Meta","prompt":1.25,"completion":4.25}),
  Object.freeze({"id":"openai/gpt-5.6-luna-pro","pin":"openai/gpt-5.6-luna-pro-20260709","tag":"openai","input":0.25,"output":1.2,"provider":"OpenAI","prompt":0.2,"completion":1.2}),
  Object.freeze({"id":"openai/gpt-5.6-luna","pin":"openai/gpt-5.6-luna-20260709","tag":"openai","input":0.25,"output":1.2,"provider":"OpenAI","prompt":0.2,"completion":1.2}),
  Object.freeze({"id":"openai/gpt-5.6-terra-pro","pin":"openai/gpt-5.6-terra-pro-20260709","tag":"openai","input":2.5,"output":12,"provider":"OpenAI","prompt":2,"completion":12}),
  Object.freeze({"id":"openai/gpt-5.6-terra","pin":"openai/gpt-5.6-terra-20260709","tag":"openai","input":2.5,"output":12,"provider":"OpenAI","prompt":2,"completion":12}),
  Object.freeze({"id":"openai/gpt-5.6-sol-pro","pin":"openai/gpt-5.6-sol-pro-20260709","tag":"openai","input":6.25,"output":30,"provider":"OpenAI","prompt":5,"completion":30}),
  Object.freeze({"id":"openai/gpt-5.6-sol","pin":"openai/gpt-5.6-sol-20260709","tag":"openai","input":6.875,"output":33,"provider":"OpenAI","prompt":5.5,"completion":33}),
  Object.freeze({"id":"x-ai/grok-4.5","pin":"x-ai/grok-4.5-20260708","tag":"xai","input":2,"output":6,"provider":"xAI","prompt":2,"completion":6}),
  Object.freeze({"id":"aion-labs/aion-3.0-mini","pin":"aion-labs/aion-3.0-mini-20260707","tag":"aion-labs","input":0.7,"output":1.4,"provider":"AionLabs","prompt":0.7,"completion":1.4}),
  Object.freeze({"id":"aion-labs/aion-3.0","pin":"aion-labs/aion-3.0-20260707","tag":"aion-labs","input":3,"output":6,"provider":"AionLabs","prompt":3,"completion":6}),
  Object.freeze({"id":"anthropic/claude-sonnet-5","pin":"anthropic/claude-sonnet-5-20260630","tag":"anthropic","input":4,"output":10,"provider":"Anthropic","prompt":2,"completion":10}),
  Object.freeze({"id":"google/gemini-3.1-flash-lite-image","pin":"google/gemini-3.1-flash-lite-image-20260630","tag":"google-ai-studio","input":0.25,"output":1.5,"provider":"Google AI Studio","prompt":0.25,"completion":1.5}),
  Object.freeze({"id":"google/gemini-3.1-flash-image","pin":"google/gemini-3.1-flash-image-20260528","tag":"google-ai-studio","input":0.5,"output":3,"provider":"Google AI Studio","prompt":0.5,"completion":3}),
  Object.freeze({"id":"google/gemini-3-pro-image","pin":"google/gemini-3-pro-image-20260528","tag":"google-vertex/global","input":2,"output":24,"provider":"Google","prompt":2,"completion":12}),
  Object.freeze({"id":"z-ai/glm-5.2","pin":"z-ai/glm-5.2-20260616","tag":"deepinfra/fp4","input":0.62,"output":2.42,"provider":"DeepInfra","prompt":0.62,"completion":2.42}),
  Object.freeze({"id":"moonshotai/kimi-k2.7-code","pin":"moonshotai/kimi-k2.7-code-20260612","tag":"inceptron/int4","input":0.63,"output":3.5,"provider":"Inceptron","prompt":0.63,"completion":3.5}),
  Object.freeze({"id":"anthropic/claude-fable-5","pin":"anthropic/claude-5-fable-20260609","tag":"anthropic","input":20,"output":50,"provider":"Anthropic","prompt":10,"completion":50}),
  Object.freeze({"id":"qwen/qwen3.7-plus","pin":"qwen/qwen3.7-plus-20260602","tag":"alibaba/us-east-1","input":0.4,"output":1.28,"provider":"Alibaba","prompt":0.32,"completion":1.28}),
  Object.freeze({"id":"minimax/minimax-m3","pin":"minimax/minimax-m3-20260531","tag":"deepinfra/fp8","input":0.3,"output":1.2,"provider":"DeepInfra","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"stepfun/step-3.7-flash","pin":"stepfun/step-3.7-flash-20260528","tag":"stepfun/fp8","input":0.2,"output":1.15,"provider":"StepFun","prompt":0.2,"completion":1.15}),
  Object.freeze({"id":"anthropic/claude-opus-4.8","pin":"anthropic/claude-4.8-opus-20260528","tag":"anthropic","input":10,"output":25,"provider":"Anthropic","prompt":5,"completion":25}),
  Object.freeze({"id":"qwen/qwen3.7-max","pin":"qwen/qwen3.7-max-20260520","tag":"alibaba","input":1.84375,"output":4.425,"provider":"Alibaba","prompt":1.475,"completion":4.425}),
  Object.freeze({"id":"google/gemini-3.5-flash","pin":"google/gemini-3.5-flash-20260519","tag":"google-ai-studio","input":1.5,"output":18,"provider":"Google AI Studio","prompt":1.5,"completion":9}),
  Object.freeze({"id":"perceptron/perceptron-mk1","pin":"perceptron/perceptron-mk1-20260512","tag":"perceptron","input":0.15,"output":1.5,"provider":"Perceptron","prompt":0.15,"completion":1.5}),
  Object.freeze({"id":"google/gemini-3.1-flash-lite","pin":"google/gemini-3.1-flash-lite-20260507","tag":"google-ai-studio","input":0.25,"output":3,"provider":"Google AI Studio","prompt":0.25,"completion":1.5}),
  Object.freeze({"id":"openai/gpt-chat-latest","pin":"openai/gpt-chat-latest-20260505","tag":"openai","input":5,"output":30,"provider":"OpenAI","prompt":5,"completion":30}),
  Object.freeze({"id":"x-ai/grok-4.3","pin":"x-ai/grok-4.3-20260430","tag":"xai","input":1.25,"output":2.5,"provider":"xAI","prompt":1.25,"completion":2.5}),
  Object.freeze({"id":"mistralai/mistral-medium-3-5","pin":"mistralai/mistral-medium-3.5-20260430","tag":"mistral/zdr","input":1.5,"output":7.5,"provider":"Mistral","prompt":1.5,"completion":7.5}),
  Object.freeze({"id":"qwen/qwen3.5-plus-20260420","pin":"qwen/qwen3.5-plus-20260420","tag":"alibaba","input":0.375,"output":1.8,"provider":"Alibaba","prompt":0.3,"completion":1.8}),
  Object.freeze({"id":"qwen/qwen3.6-flash","pin":"qwen/qwen3.6-flash","tag":"alibaba","input":0.234375,"output":1.125,"provider":"Alibaba","prompt":0.1875,"completion":1.125}),
  Object.freeze({"id":"qwen/qwen3.6-35b-a3b","pin":"qwen/qwen3.6-35b-a3b-20260415","tag":"darkbloom/fp4","input":0.12,"output":0.9,"provider":"Darkbloom","prompt":0.12,"completion":0.9}),
  Object.freeze({"id":"qwen/qwen3.6-27b","pin":"qwen/qwen3.6-27b-20260422","tag":"alibaba","input":0.45,"output":3.2,"provider":"Alibaba","prompt":0.45,"completion":3.2}),
  Object.freeze({"id":"openai/gpt-5.5-pro","pin":"openai/gpt-5.5-pro-20260423","tag":"openai","input":30,"output":180,"provider":"OpenAI","prompt":30,"completion":180}),
  Object.freeze({"id":"openai/gpt-5.5","pin":"openai/gpt-5.5-20260423","tag":"openai","input":5,"output":30,"provider":"OpenAI","prompt":5,"completion":30}),
  Object.freeze({"id":"deepseek/deepseek-v4-pro","pin":"deepseek/deepseek-v4-pro-20260423","tag":"relace/fp4","input":0.89,"output":1.5069,"provider":"Relace","prompt":0.89,"completion":1.5069}),
  Object.freeze({"id":"deepseek/deepseek-v4-flash","pin":"deepseek/deepseek-v4-flash-20260423","tag":"deepinfra/fp8","input":0.09,"output":0.18,"provider":"DeepInfra","prompt":0.09,"completion":0.18}),
  Object.freeze({"id":"openai/gpt-5.4-image-2","pin":"openai/gpt-5.4-image-2-20260421","tag":"openai","input":8,"output":15,"provider":"OpenAI","prompt":8,"completion":15}),
  Object.freeze({"id":"moonshotai/kimi-k2.6","pin":"moonshotai/kimi-k2.6-20260420","tag":"digitalocean","input":0.65,"output":3.41,"provider":"DigitalOcean","prompt":0.65,"completion":3.41}),
  Object.freeze({"id":"anthropic/claude-opus-4.7","pin":"anthropic/claude-4.7-opus-20260416","tag":"anthropic","input":10,"output":25,"provider":"Anthropic","prompt":5,"completion":25}),
  Object.freeze({"id":"z-ai/glm-5.1","pin":"z-ai/glm-5.1-20260406","tag":"streamlake/fp8","input":1.95,"output":6.2,"provider":"StreamLake","prompt":1.95,"completion":6.2}),
  Object.freeze({"id":"google/gemma-4-26b-a4b-it","pin":"google/gemma-4-26b-a4b-it-20260403","tag":"darkbloom/int4","input":0.075,"output":0.225,"provider":"Darkbloom","prompt":0.075,"completion":0.225}),
  Object.freeze({"id":"google/gemma-4-31b-it","pin":"google/gemma-4-31b-it-20260402","tag":"primeintellect/fp8","input":0.083,"output":0.139,"provider":"PrimeIntellect","prompt":0.083,"completion":0.139}),
  Object.freeze({"id":"qwen/qwen3.6-plus","pin":"qwen/qwen3.6-plus-04-02","tag":"alibaba","input":0.40625,"output":1.95,"provider":"Alibaba","prompt":0.325,"completion":1.95}),
  Object.freeze({"id":"z-ai/glm-5v-turbo","pin":"z-ai/glm-5v-turbo-20260401","tag":"z-ai/fp8","input":1.2,"output":4,"provider":"Z.AI","prompt":1.2,"completion":4}),
  Object.freeze({"id":"x-ai/grok-4.20-multi-agent","pin":"x-ai/grok-4.20-multi-agent-20260309","tag":"xai","input":1.25,"output":2.5,"provider":"xAI","prompt":1.25,"completion":2.5}),
  Object.freeze({"id":"x-ai/grok-4.20","pin":"x-ai/grok-4.20-20260309","tag":"xai","input":1.25,"output":2.5,"provider":"xAI","prompt":1.25,"completion":2.5}),
  Object.freeze({"id":"rekaai/reka-edge","pin":"rekaai/reka-edge-2603","tag":"reka","input":0.1,"output":0.1,"provider":"Reka","prompt":0.1,"completion":0.1}),
  Object.freeze({"id":"minimax/minimax-m2.7","pin":"minimax/minimax-m2.7-20260318","tag":"groq","input":0.6,"output":1.8,"provider":"Groq","prompt":0.6,"completion":1.8}),
  Object.freeze({"id":"openai/gpt-5.4-nano","pin":"openai/gpt-5.4-nano-20260317","tag":"openai","input":0.2,"output":1.25,"provider":"OpenAI","prompt":0.2,"completion":1.25}),
  Object.freeze({"id":"openai/gpt-5.4-mini","pin":"openai/gpt-5.4-mini-20260317","tag":"openai","input":0.75,"output":4.5,"provider":"OpenAI","prompt":0.75,"completion":4.5}),
  Object.freeze({"id":"mistralai/mistral-small-2603","pin":"mistralai/mistral-small-2603","tag":"mistral/zdr","input":0.15,"output":0.6,"provider":"Mistral","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"nvidia/nemotron-3-super-120b-a12b","pin":"nvidia/nemotron-3-super-120b-a12b-20230311","tag":"deepinfra/bf16","input":0.075,"output":0.4,"provider":"DeepInfra","prompt":0.075,"completion":0.4}),
  Object.freeze({"id":"bytedance-seed/seed-2.0-lite","pin":"bytedance-seed/seed-2.0-lite-20260309","tag":"seed/fp8","input":0.25,"output":2,"provider":"Seed","prompt":0.25,"completion":2}),
  Object.freeze({"id":"qwen/qwen3.5-9b","pin":"qwen/qwen3.5-9b-20260310","tag":"darkbloom/fp4","input":0.085,"output":0.125,"provider":"Darkbloom","prompt":0.085,"completion":0.125}),
  Object.freeze({"id":"openai/gpt-5.4-pro","pin":"openai/gpt-5.4-pro-20260305","tag":"openai","input":30,"output":180,"provider":"OpenAI","prompt":30,"completion":180}),
  Object.freeze({"id":"openai/gpt-5.4","pin":"openai/gpt-5.4-20260305","tag":"openai","input":2.5,"output":15,"provider":"OpenAI","prompt":2.5,"completion":15}),
  Object.freeze({"id":"bytedance-seed/seed-2.0-mini","pin":"bytedance-seed/seed-2.0-mini-20260224","tag":"seed/fp8","input":0.1,"output":0.4,"provider":"Seed","prompt":0.1,"completion":0.4}),
  Object.freeze({"id":"qwen/qwen3.5-35b-a3b","pin":"qwen/qwen3.5-35b-a3b-20260224","tag":"deepinfra/fp8","input":0.14,"output":1,"provider":"DeepInfra","prompt":0.14,"completion":1}),
  Object.freeze({"id":"qwen/qwen3.5-27b","pin":"qwen/qwen3.5-27b-20260224","tag":"alibaba","input":0.26,"output":2.6,"provider":"Alibaba","prompt":0.26,"completion":2.6}),
  Object.freeze({"id":"qwen/qwen3.5-122b-a10b","pin":"qwen/qwen3.5-122b-a10b-20260224","tag":"alibaba","input":0.26,"output":2.08,"provider":"Alibaba","prompt":0.26,"completion":2.08}),
  Object.freeze({"id":"qwen/qwen3.5-flash-02-23","pin":"qwen/qwen3.5-flash-20260224","tag":"alibaba","input":0.065,"output":0.26,"provider":"Alibaba","prompt":0.065,"completion":0.26}),
  Object.freeze({"id":"google/gemini-3.1-pro-preview-customtools","pin":"google/gemini-3.1-pro-preview-customtools-20260219","tag":"google-ai-studio","input":2,"output":24,"provider":"Google AI Studio","prompt":2,"completion":12}),
  Object.freeze({"id":"openai/gpt-5.3-codex","pin":"openai/gpt-5.3-codex-20260224","tag":"openai","input":1.75,"output":14,"provider":"OpenAI","prompt":1.75,"completion":14}),
  Object.freeze({"id":"aion-labs/aion-2.0","pin":"aion-labs/aion-2.0-20260223","tag":"aion-labs","input":0.8,"output":1.6,"provider":"AionLabs","prompt":0.8,"completion":1.6}),
  Object.freeze({"id":"google/gemini-3.1-pro-preview","pin":"google/gemini-3.1-pro-preview-20260219","tag":"google-ai-studio","input":2,"output":24,"provider":"Google AI Studio","prompt":2,"completion":12}),
  Object.freeze({"id":"anthropic/claude-sonnet-4.6","pin":"anthropic/claude-4.6-sonnet-20260217","tag":"anthropic","input":6,"output":15,"provider":"Anthropic","prompt":3,"completion":15}),
  Object.freeze({"id":"qwen/qwen3.5-plus-02-15","pin":"qwen/qwen3.5-plus-20260216","tag":"alibaba","input":0.26,"output":1.56,"provider":"Alibaba","prompt":0.26,"completion":1.56}),
  Object.freeze({"id":"qwen/qwen3.5-397b-a17b","pin":"qwen/qwen3.5-397b-a17b-20260216","tag":"alibaba","input":0.5,"output":3.6,"provider":"Alibaba","prompt":0.5,"completion":3.6}),
  Object.freeze({"id":"minimax/minimax-m2.5","pin":"minimax/minimax-m2.5-20260211","tag":"digitalocean","input":0.3,"output":1.2,"provider":"DigitalOcean","prompt":0.3,"completion":1.2}),
  Object.freeze({"id":"z-ai/glm-5","pin":"z-ai/glm-5-20260211","tag":"streamlake/fp8","input":0.6,"output":1.92,"provider":"StreamLake","prompt":0.6,"completion":1.92}),
  Object.freeze({"id":"anthropic/claude-opus-4.6","pin":"anthropic/claude-4.6-opus-20260205","tag":"anthropic","input":10,"output":25,"provider":"Anthropic","prompt":5,"completion":25}),
  Object.freeze({"id":"qwen/qwen3-coder-next","pin":"qwen/qwen3-coder-next-2025-02-03","tag":"chutes/fp4","input":0.12,"output":0.8,"provider":"Chutes","prompt":0.12,"completion":0.8}),
  Object.freeze({"id":"moonshotai/kimi-k2.5","pin":"moonshotai/kimi-k2.5-0127","tag":"siliconflow/int4","input":0.6,"output":3,"provider":"SiliconFlow","prompt":0.6,"completion":3}),
  Object.freeze({"id":"writer/palmyra-x5","pin":"writer/palmyra-x5-20250428","tag":"amazon-bedrock","input":0.6,"output":6,"provider":"Amazon Bedrock","prompt":0.6,"completion":6}),
  Object.freeze({"id":"openai/gpt-audio","pin":"openai/gpt-audio","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2.5,"completion":10}),
  Object.freeze({"id":"openai/gpt-audio-mini","pin":"openai/gpt-audio-mini","tag":"openai","input":0.6,"output":2.4,"provider":"OpenAI","prompt":0.6,"completion":2.4}),
  Object.freeze({"id":"z-ai/glm-4.7-flash","pin":"z-ai/glm-4.7-flash-20260119","tag":"cloudflare","input":0.0605,"output":0.4,"provider":"Cloudflare","prompt":0.0605,"completion":0.4}),
  Object.freeze({"id":"z-ai/glm-4.7","pin":"z-ai/glm-4.7-20251222","tag":"deepinfra/fp4","input":0.4,"output":1.75,"provider":"DeepInfra","prompt":0.4,"completion":1.75}),
  Object.freeze({"id":"google/gemini-3-flash-preview","pin":"google/gemini-3-flash-preview-20251217","tag":"google-ai-studio","input":0.5,"output":6,"provider":"Google AI Studio","prompt":0.5,"completion":3}),
  Object.freeze({"id":"openai/gpt-5.2-pro","pin":"openai/gpt-5.2-pro-20251211","tag":"openai","input":21,"output":168,"provider":"OpenAI","prompt":21,"completion":168}),
  Object.freeze({"id":"openai/gpt-5.2","pin":"openai/gpt-5.2-20251211","tag":"openai","input":1.75,"output":14,"provider":"OpenAI","prompt":1.75,"completion":14}),
  Object.freeze({"id":"relace/relace-search","pin":"relace/relace-search-20251208","tag":"relace/bf16","input":1,"output":3,"provider":"Relace","prompt":1,"completion":3}),
  Object.freeze({"id":"z-ai/glm-4.6v","pin":"z-ai/glm-4.6-20251208","tag":"z-ai/fp8","input":0.3,"output":0.9,"provider":"Z.AI","prompt":0.3,"completion":0.9}),
  Object.freeze({"id":"amazon/nova-2-lite-v1","pin":"amazon/nova-2-lite-v1","tag":"amazon-bedrock","input":0.33,"output":2.75,"provider":"Amazon Bedrock","prompt":0.33,"completion":2.75}),
  Object.freeze({"id":"mistralai/ministral-14b-2512","pin":"mistralai/ministral-14b-2512","tag":"mistral/zdr","input":0.2,"output":0.2,"provider":"Mistral","prompt":0.2,"completion":0.2}),
  Object.freeze({"id":"mistralai/ministral-8b-2512","pin":"mistralai/ministral-8b-2512","tag":"mistral/zdr","input":0.15,"output":0.15,"provider":"Mistral","prompt":0.15,"completion":0.15}),
  Object.freeze({"id":"mistralai/ministral-3b-2512","pin":"mistralai/ministral-3b-2512","tag":"mistral/zdr","input":0.1,"output":0.1,"provider":"Mistral","prompt":0.1,"completion":0.1}),
  Object.freeze({"id":"mistralai/mistral-large-2512","pin":"mistralai/mistral-large-2512","tag":"amazon-bedrock/us-east-2","input":0.5,"output":1.5,"provider":"Amazon Bedrock","prompt":0.5,"completion":1.5}),
  Object.freeze({"id":"anthropic/claude-opus-4.5","pin":"anthropic/claude-4.5-opus-20251124","tag":"anthropic","input":10,"output":25,"provider":"Anthropic","prompt":5,"completion":25}),
  Object.freeze({"id":"openai/gpt-5.1","pin":"openai/gpt-5.1-20251113","tag":"openai","input":1.25,"output":10,"provider":"OpenAI","prompt":1.25,"completion":10}),
  Object.freeze({"id":"perplexity/sonar-pro-search","pin":"perplexity/sonar-pro-search","tag":"perplexity","input":3,"output":15,"provider":"Perplexity","prompt":3,"completion":15}),
  Object.freeze({"id":"mistralai/voxtral-small-24b-2507","pin":"mistralai/voxtral-small-24b-2507","tag":"mistral/zdr","input":0.1,"output":0.3,"provider":"Mistral","prompt":0.1,"completion":0.3}),
  Object.freeze({"id":"openai/gpt-oss-safeguard-20b","pin":"openai/gpt-oss-safeguard-20b","tag":"amazon-bedrock/us-east-2","input":0.17,"output":0.36,"provider":"Amazon Bedrock","prompt":0.17,"completion":0.36}),
  Object.freeze({"id":"anthropic/claude-haiku-4.5","pin":"anthropic/claude-4.5-haiku-20251001","tag":"anthropic","input":2,"output":5,"provider":"Anthropic","prompt":1,"completion":5}),
  Object.freeze({"id":"qwen/qwen3-vl-8b-instruct","pin":"qwen/qwen3-vl-8b-instruct","tag":"parasail/bf16","input":0.25,"output":0.75,"provider":"Parasail","prompt":0.25,"completion":0.75}),
  Object.freeze({"id":"google/gemini-2.5-flash-image","pin":"google/gemini-2.5-flash-image","tag":"google-vertex/global","input":0.3,"output":5,"provider":"Google","prompt":0.3,"completion":2.5}),
  Object.freeze({"id":"qwen/qwen3-vl-30b-a3b-instruct","pin":"qwen/qwen3-vl-30b-a3b-instruct","tag":"deepinfra/fp8","input":0.15,"output":0.6,"provider":"DeepInfra","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"z-ai/glm-4.6","pin":"z-ai/glm-4.6","tag":"deepinfra/fp4","input":0.5,"output":2,"provider":"DeepInfra","prompt":0.5,"completion":2}),
  Object.freeze({"id":"anthropic/claude-sonnet-4.5","pin":"anthropic/claude-4.5-sonnet-20250929","tag":"amazon-bedrock","input":6,"output":15,"provider":"Amazon Bedrock","prompt":3,"completion":15}),
  Object.freeze({"id":"deepseek/deepseek-v3.2-exp","pin":"deepseek/deepseek-v3.2-exp","tag":"siliconflow/fp8","input":0.27,"output":0.41,"provider":"SiliconFlow","prompt":0.27,"completion":0.41}),
  Object.freeze({"id":"thedrummer/cydonia-24b-v4.1","pin":"thedrummer/cydonia-24b-v4.1","tag":"parasail/bf16","input":0.3,"output":0.5,"provider":"Parasail","prompt":0.3,"completion":0.5}),
  Object.freeze({"id":"relace/relace-apply-3","pin":"relace/relace-apply-3","tag":"relace/fp8","input":0.85,"output":1.25,"provider":"Relace","prompt":0.85,"completion":1.25}),
  Object.freeze({"id":"qwen/qwen3-vl-235b-a22b-instruct","pin":"qwen/qwen3-vl-235b-a22b-instruct","tag":"deepinfra/fp8","input":0.21,"output":1.9,"provider":"DeepInfra","prompt":0.21,"completion":1.9}),
  Object.freeze({"id":"deepseek/deepseek-v3.1-terminus","pin":"deepseek/deepseek-v3.1-terminus","tag":"siliconflow/fp8","input":0.27,"output":1,"provider":"SiliconFlow","prompt":0.27,"completion":1}),
  Object.freeze({"id":"qwen/qwen3-coder-flash","pin":"qwen/qwen3-coder-flash","tag":"alibaba","input":0.24375,"output":0.975,"provider":"Alibaba","prompt":0.195,"completion":0.975}),
  Object.freeze({"id":"qwen/qwen3-next-80b-a3b-instruct","pin":"qwen/qwen3-next-80b-a3b-instruct-2509","tag":"deepinfra/fp8","input":0.09,"output":1.1,"provider":"DeepInfra","prompt":0.09,"completion":1.1}),
  Object.freeze({"id":"deepseek/deepseek-chat-v3.1","pin":"deepseek/deepseek-chat-v3.1","tag":"deepinfra/fp4","input":0.25,"output":0.95,"provider":"DeepInfra","prompt":0.25,"completion":0.95}),
  Object.freeze({"id":"openai/gpt-oss-120b","pin":"openai/gpt-oss-120b","tag":"google-vertex/global","input":0.09,"output":0.36,"provider":"Google","prompt":0.09,"completion":0.36}),
  Object.freeze({"id":"openai/gpt-oss-20b","pin":"openai/gpt-oss-20b","tag":"darkbloom/fp4","input":0.03,"output":0.13,"provider":"Darkbloom","prompt":0.03,"completion":0.13}),
  Object.freeze({"id":"anthropic/claude-opus-4.1","pin":"anthropic/claude-4.1-opus-20250805","tag":"amazon-bedrock","input":30,"output":75,"provider":"Amazon Bedrock","prompt":15,"completion":75}),
  Object.freeze({"id":"mistralai/codestral-2508","pin":"mistralai/codestral-2508","tag":"mistral","input":0.3,"output":0.9,"provider":"Mistral","prompt":0.3,"completion":0.9}),
  Object.freeze({"id":"qwen/qwen3-coder-30b-a3b-instruct","pin":"qwen/qwen3-coder-30b-a3b-instruct","tag":"siliconflow/fp8","input":0.07,"output":0.28,"provider":"SiliconFlow","prompt":0.07,"completion":0.28}),
  Object.freeze({"id":"qwen/qwen3-30b-a3b-instruct-2507","pin":"qwen/qwen3-30b-a3b-instruct-2507","tag":"siliconflow/fp8","input":0.09,"output":0.3,"provider":"SiliconFlow","prompt":0.09,"completion":0.3}),
  Object.freeze({"id":"z-ai/glm-4.5-air","pin":"z-ai/glm-4.5-air","tag":"siliconflow/fp8","input":0.2,"output":1.1,"provider":"SiliconFlow","prompt":0.2,"completion":1.1}),
  Object.freeze({"id":"qwen/qwen3-coder","pin":"qwen/qwen3-coder-480b-a35b-07-25","tag":"deepinfra/turbo","input":0.3,"output":1,"provider":"DeepInfra","prompt":0.3,"completion":1}),
  Object.freeze({"id":"bytedance/ui-tars-1.5-7b","pin":"bytedance/ui-tars-1.5-7b","tag":"parasail/bf16","input":0.1,"output":0.2,"provider":"Parasail","prompt":0.1,"completion":0.2}),
  Object.freeze({"id":"google/gemini-2.5-flash-lite","pin":"google/gemini-2.5-flash-lite","tag":"google-ai-studio","input":0.1,"output":0.8,"provider":"Google AI Studio","prompt":0.1,"completion":0.4}),
  Object.freeze({"id":"qwen/qwen3-235b-a22b-2507","pin":"qwen/qwen3-235b-a22b-07-25","tag":"deepinfra/fp8","input":0.09,"output":0.55,"provider":"DeepInfra","prompt":0.09,"completion":0.55}),
  Object.freeze({"id":"cognitivecomputations/dolphin-mistral-24b-venice-edition","pin":"venice/uncensored","tag":"venice/fp16","input":0.1,"output":0.45,"provider":"Venice","prompt":0.1,"completion":0.45}),
  Object.freeze({"id":"tngtech/deepseek-r1t2-chimera","pin":"tngtech/deepseek-r1t2-chimera","tag":"featherless/fp4","input":1,"output":2.625,"provider":"Featherless","prompt":1,"completion":2.625}),
  Object.freeze({"id":"morph/morph-v3-large","pin":"morph/morph-v3-large","tag":"morph/fp8","input":0.9,"output":1.9,"provider":"Morph","prompt":0.9,"completion":1.9}),
  Object.freeze({"id":"morph/morph-v3-fast","pin":"morph/morph-v3-fast","tag":"morph/fp8","input":0.8,"output":1.2,"provider":"Morph","prompt":0.8,"completion":1.2}),
  Object.freeze({"id":"mistralai/mistral-small-3.2-24b-instruct","pin":"mistralai/mistral-small-3.2-24b-instruct-2506","tag":"deepinfra/fp8","input":0.075,"output":0.2,"provider":"DeepInfra","prompt":0.075,"completion":0.2}),
  Object.freeze({"id":"deepseek/deepseek-r1-0528","pin":"deepseek/deepseek-r1-0528","tag":"deepinfra/fp4","input":0.5,"output":2.15,"provider":"DeepInfra","prompt":0.5,"completion":2.15}),
  Object.freeze({"id":"meta-llama/llama-guard-4-12b","pin":"meta-llama/llama-guard-4-12b","tag":"deepinfra/bf16","input":0.18,"output":0.18,"provider":"DeepInfra","prompt":0.18,"completion":0.18}),
  Object.freeze({"id":"qwen/qwen3-30b-a3b","pin":"qwen/qwen3-30b-a3b-04-28","tag":"deepinfra/fp8","input":0.12,"output":0.5,"provider":"DeepInfra","prompt":0.12,"completion":0.5}),
  Object.freeze({"id":"qwen/qwen3-14b","pin":"qwen/qwen3-14b-04-28","tag":"deepinfra/fp8","input":0.12,"output":0.24,"provider":"DeepInfra","prompt":0.12,"completion":0.24}),
  Object.freeze({"id":"qwen/qwen3-32b","pin":"qwen/qwen3-32b-04-28","tag":"deepinfra/fp8","input":0.08,"output":0.28,"provider":"DeepInfra","prompt":0.08,"completion":0.28}),
  Object.freeze({"id":"openai/gpt-4.1","pin":"openai/gpt-4.1-2025-04-14","tag":"openai","input":2,"output":8,"provider":"OpenAI","prompt":2,"completion":8}),
  Object.freeze({"id":"meta-llama/llama-4-maverick","pin":"meta-llama/llama-4-maverick-17b-128e-instruct","tag":"parasail/fp8","input":0.35,"output":1,"provider":"Parasail","prompt":0.35,"completion":1}),
  Object.freeze({"id":"meta-llama/llama-4-scout","pin":"meta-llama/llama-4-scout-17b-16e-instruct","tag":"deepinfra/fp8","input":0.1,"output":0.3,"provider":"DeepInfra","prompt":0.1,"completion":0.3}),
  Object.freeze({"id":"deepseek/deepseek-chat-v3-0324","pin":"deepseek/deepseek-chat-v3-0324","tag":"siliconflow/fp8","input":0.25,"output":1,"provider":"SiliconFlow","prompt":0.25,"completion":1}),
  Object.freeze({"id":"mistralai/mistral-small-3.1-24b-instruct","pin":"mistralai/mistral-small-3.1-24b-instruct-2503","tag":"cloudflare","input":0.351,"output":0.555,"provider":"Cloudflare","prompt":0.351,"completion":0.555}),
  Object.freeze({"id":"google/gemma-3-4b-it","pin":"google/gemma-3-4b-it","tag":"parasail/bf16","input":0.05,"output":0.1,"provider":"Parasail","prompt":0.05,"completion":0.1}),
  Object.freeze({"id":"google/gemma-3-12b-it","pin":"google/gemma-3-12b-it","tag":"deepinfra/bf16","input":0.05,"output":0.15,"provider":"DeepInfra","prompt":0.05,"completion":0.15}),
  Object.freeze({"id":"cohere/command-a","pin":"cohere/command-a-03-2025","tag":"cohere","input":2.5,"output":10,"provider":"Cohere","prompt":2.5,"completion":10}),
  Object.freeze({"id":"rekaai/reka-flash-3","pin":"rekaai/reka-flash-3","tag":"reka","input":0.1,"output":0.2,"provider":"Reka","prompt":0.1,"completion":0.2}),
  Object.freeze({"id":"google/gemma-3-27b-it","pin":"google/gemma-3-27b-it","tag":"deepinfra/fp8","input":0.08,"output":0.45,"provider":"DeepInfra","prompt":0.08,"completion":0.45}),
  Object.freeze({"id":"thedrummer/skyfall-36b-v2","pin":"thedrummer/skyfall-36b-v2","tag":"parasail/fp8","input":0.55,"output":0.8,"provider":"Parasail","prompt":0.55,"completion":0.8}),
  Object.freeze({"id":"perplexity/sonar-reasoning-pro","pin":"perplexity/sonar-reasoning-pro","tag":"perplexity","input":2,"output":8,"provider":"Perplexity","prompt":2,"completion":8}),
  Object.freeze({"id":"perplexity/sonar-pro","pin":"perplexity/sonar-pro","tag":"perplexity","input":3,"output":15,"provider":"Perplexity","prompt":3,"completion":15}),
  Object.freeze({"id":"perplexity/sonar-deep-research","pin":"perplexity/sonar-deep-research","tag":"perplexity","input":2,"output":11,"provider":"Perplexity","prompt":2,"completion":8}),
  Object.freeze({"id":"aion-labs/aion-rp-llama-3.1-8b","pin":"aion-labs/aion-rp-llama-3.1-8b","tag":"aion-labs","input":0.8,"output":1.6,"provider":"AionLabs","prompt":0.8,"completion":1.6}),
  Object.freeze({"id":"qwen/qwen2.5-vl-72b-instruct","pin":"qwen/qwen2.5-vl-72b-instruct","tag":"parasail/fp8","input":0.8,"output":1,"provider":"Parasail","prompt":0.8,"completion":1}),
  Object.freeze({"id":"qwen/qwen-plus","pin":"qwen/qwen-plus-2025-01-25","tag":"alibaba","input":0.325,"output":0.78,"provider":"Alibaba","prompt":0.26,"completion":0.78}),
  Object.freeze({"id":"mistralai/mistral-small-24b-instruct-2501","pin":"mistralai/mistral-small-24b-instruct-2501","tag":"deepinfra/fp8","input":0.05,"output":0.08,"provider":"DeepInfra","prompt":0.05,"completion":0.08}),
  Object.freeze({"id":"perplexity/sonar","pin":"perplexity/sonar","tag":"perplexity","input":1,"output":1,"provider":"Perplexity","prompt":1,"completion":1}),
  Object.freeze({"id":"microsoft/phi-4","pin":"microsoft/phi-4","tag":"deepinfra/bf16","input":0.07,"output":0.14,"provider":"DeepInfra","prompt":0.07,"completion":0.14}),
  Object.freeze({"id":"deepseek/deepseek-chat","pin":"deepseek/deepseek-chat-v3","tag":"streamlake","input":0.2574,"output":1.0287,"provider":"StreamLake","prompt":0.2574,"completion":1.0287}),
  Object.freeze({"id":"cohere/command-r7b-12-2024","pin":"cohere/command-r7b-12-2024","tag":"cohere","input":0.0375,"output":0.15,"provider":"Cohere","prompt":0.0375,"completion":0.15}),
  Object.freeze({"id":"meta-llama/llama-3.3-70b-instruct","pin":"meta-llama/llama-3.3-70b-instruct","tag":"deepinfra/turbo","input":0.59,"output":0.79,"provider":"DeepInfra","prompt":0.59,"completion":0.79}),
  Object.freeze({"id":"amazon/nova-lite-v1","pin":"amazon/nova-lite-v1","tag":"amazon-bedrock","input":0.06,"output":0.24,"provider":"Amazon Bedrock","prompt":0.06,"completion":0.24}),
  Object.freeze({"id":"amazon/nova-micro-v1","pin":"amazon/nova-micro-v1","tag":"amazon-bedrock","input":0.035,"output":0.14,"provider":"Amazon Bedrock","prompt":0.035,"completion":0.14}),
  Object.freeze({"id":"amazon/nova-pro-v1","pin":"amazon/nova-pro-v1","tag":"amazon-bedrock","input":0.8,"output":3.2,"provider":"Amazon Bedrock","prompt":0.8,"completion":3.2}),
  Object.freeze({"id":"openai/gpt-4o-2024-11-20","pin":"openai/gpt-4o-2024-11-20","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2.5,"completion":10}),
  Object.freeze({"id":"qwen/qwen-2.5-coder-32b-instruct","pin":"qwen/qwen-2.5-coder-32b-instruct","tag":"cloudflare","input":0.66,"output":1,"provider":"Cloudflare","prompt":0.66,"completion":1}),
  Object.freeze({"id":"thedrummer/unslopnemo-12b","pin":"thedrummer/unslopnemo-12b","tag":"parasail/bf16","input":0.4,"output":0.4,"provider":"Parasail","prompt":0.4,"completion":0.4}),
  Object.freeze({"id":"meta-llama/llama-3.2-3b-instruct","pin":"meta-llama/llama-3.2-3b-instruct","tag":"parasail/bf16","input":0.05,"output":0.33,"provider":"Parasail","prompt":0.05,"completion":0.33}),
  Object.freeze({"id":"qwen/qwen-2.5-72b-instruct","pin":"qwen/qwen-2.5-72b-instruct","tag":"deepinfra/fp8","input":0.36,"output":0.4,"provider":"DeepInfra","prompt":0.36,"completion":0.4}),
  Object.freeze({"id":"cohere/command-r-08-2024","pin":"cohere/command-r-08-2024","tag":"cohere","input":0.15,"output":0.6,"provider":"Cohere","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"cohere/command-r-plus-08-2024","pin":"cohere/command-r-plus-08-2024","tag":"cohere","input":2.5,"output":10,"provider":"Cohere","prompt":2.5,"completion":10}),
  Object.freeze({"id":"sao10k/l3-lunaris-8b","pin":"sao10k/l3-lunaris-8b","tag":"parasail/bf16","input":0.04,"output":0.05,"provider":"Parasail","prompt":0.04,"completion":0.05}),
  Object.freeze({"id":"openai/gpt-4o-2024-08-06","pin":"openai/gpt-4o-2024-08-06","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2.5,"completion":10}),
  Object.freeze({"id":"meta-llama/llama-3.1-70b-instruct","pin":"meta-llama/llama-3.1-70b-instruct","tag":"amazon-bedrock","input":0.72,"output":0.72,"provider":"Amazon Bedrock","prompt":0.72,"completion":0.72}),
  Object.freeze({"id":"meta-llama/llama-3.1-8b-instruct","pin":"meta-llama/llama-3.1-8b-instruct","tag":"deepinfra/fp8","input":0.02,"output":0.04,"provider":"DeepInfra","prompt":0.02,"completion":0.04}),
  Object.freeze({"id":"mistralai/mistral-nemo","pin":"mistralai/mistral-nemo","tag":"deepinfra/fp8","input":0.029,"output":0.03,"provider":"DeepInfra","prompt":0.029,"completion":0.03}),
  Object.freeze({"id":"openai/gpt-4o-mini","pin":"openai/gpt-4o-mini","tag":"openai","input":0.15,"output":0.6,"provider":"OpenAI","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"openai/gpt-4o-mini-2024-07-18","pin":"openai/gpt-4o-mini-2024-07-18","tag":"openai","input":0.15,"output":0.6,"provider":"OpenAI","prompt":0.15,"completion":0.6}),
  Object.freeze({"id":"google/gemma-2-27b-it","pin":"google/gemma-2-27b-it","tag":"nextbit/int4","input":0.65,"output":0.65,"provider":"NextBit","prompt":0.65,"completion":0.65}),
  Object.freeze({"id":"openai/gpt-4o","pin":"openai/gpt-4o","tag":"openai","input":2.5,"output":10,"provider":"OpenAI","prompt":2.5,"completion":10}),
  Object.freeze({"id":"gryphe/mythomax-l2-13b","pin":"gryphe/mythomax-l2-13b","tag":"parasail/fp16","input":0.08,"output":0.11,"provider":"Parasail","prompt":0.08,"completion":0.11}),
]);
const byID=new Map(reviewed.map(r=>[r.id,r]));
// 1214 has time-of-day public list prices. The reviewed manual endpoint
// has a separate lower tariff. Never apply the public rate to the request.
const flash="deepseek/deepseek-v4.1-flash-1214";
const listedFlash={prompt:0.3,input:0.3,completion:1.2,output:1.2};
const fields=["input","output","prompt","completion"];
export function manualCeiling(item){
  if(item.id!==flash)return item;
  const bound=byID.get(item.id);
  if(bound.pin!==item.pin)throw Error("model_unavailable");
  const capped={...item};
  for(const k of fields)capped[k]=Math.min(item[k],bound[k]);
  return capped;
}
export const rules={
  allowed_models:reviewed.map(r=>r.pin),
  allowed_providers:[...new Set(reviewed.map(r=>r.tag.split('/')[0]))]
};
export function routeInventory(router,enabled=ids=>ids){
 let visible=[],until=0,loading=null;
 let policy;
 function autoCandidates(ids=enabled(visible)){
   const selected=[];
   for(const id of ids){
     const r=byID.get(id);
     if(r&&policy?.allowed_models.includes(r.pin)&&policy.allowed_providers.includes(r.tag.split('/')[0]))
       selected.push(id);
   }
   return selected;
 }
 function available(){
   const ids=enabled(visible.slice());
   return autoCandidates(ids).length ? [...enabled([smartAuto]),...ids] : ids;
 }
 function restrict(data){
   if(data?.id!==router.guardrail||data.policy_type!=='model_availability')throw Error('policy_review');
   const cfg=data.config;
   if(!Array.isArray(cfg?.allowed_models)||!Array.isArray(cfg?.allowed_providers)||
      !cfg.allowed_models.length||!cfg.allowed_providers.length||
      !cfg.allowed_models.every(pin=>rules.allowed_models.includes(pin))||
      !cfg.allowed_providers.every(tag=>rules.allowed_providers.includes(tag)))throw Error('policy_review');
   return cfg;
 }
 // Cache only the public price sheet for 25 s. Pin, endpoint limits, authorization,
 // account funding and key assignments are still enforced on every dispatch.
 let sheet, loadingSheet;
 const limitAPI=api=>async(path,...args)=>{
   if(path==='models'&&sheet?.until>Date.now())return sheet.value;
   const result=path==='models'
     ? await (loadingSheet??=api(path,...args).finally(()=>{loadingSheet=null}))
     : await api(path,...args);
   if(path.startsWith('guardrails/policies/model-availability/'))policy=restrict(result.data);
   if(path==='models'){
     const rows=result.data.filter(row=>byID.has(row.id));
     const rates=liveCatalog(rows,{version:()=>true});
     // Manual routes retain their per-endpoint ceilings. Auto is already
     // guarded by the customer's key and its per-request monetary reservation.
     const value={autoRows:rows.filter(row=>rates.get(row.id)?.pin===byID.get(row.id).pin),data:rows.filter(row=>{
       const bound=byID.get(row.id),rate=rates.get(row.id);
       return rate?.pin===bound.pin&&
         fields.every(k=>rate[k]<=(row.id===flash?listedFlash:bound)[k]);
     })};
     sheet={value,until:Date.now()+25000};return value;
   }
   if(path.startsWith('models/')&&path.endsWith('/endpoints')){
     const data=result.data,rule=byID.get(data?.id);
     const primary=data.endpoints.filter(e=>{
       if(!rule||e.tag!==rule.tag||e.provider_name!==rule.provider)return false;
       if(rule.id!==flash||!sheet)return true;
       const row=sheet.value.data.find(item=>item.id===flash);
       const rate=row&&liveCatalog([{...row,pricing:e.pricing}],{version:()=>true}).get(flash);
       return rate&&fields.every(k=>rate[k]<=rule[k]);
     });
     // A reviewed alternative for the private Flash pass. Same exact model, provider
     // allowlist, collection policy, context and live price checks. No request replay.
     const fast=rule?.id==="deepseek/deepseek-v4-flash"
       ? data.endpoints.filter(e=>e.tag==="cohere/fp8" && e.provider_name==="Cohere" && e.uptime_last_30m>=99)
       : [];
     const otherTags=data.endpoints.filter(e=>!primary.includes(e)&&!fast.includes(e)&&e.status===0).map(e=>e.tag);
     return {...result,data:{...data,endpoints:[...fast,...primary],otherTags}};
   }
   return result;
 };
 function publish(ids){
   visible=reviewed.filter(r=>ids.includes(r.id)).map(r=>r.id);
   until=visible.length ? Date.now()+300000 : 0;
   return available();
 }
 async function list(ai){
   if(Date.now()<until)return available();
   if(!loading)loading=ai.refreshRoutes().then(publish).finally(()=>{loading=null});
   await loading;return available();
 }
 function authorizedAuto(){
   return enabled(reviewed.map(r=>r.id));
 }
 // Derive input capabilities from the same filtered sheet as the manual routes.
 function imageModels(models) {
   const vision=new Set(sheet?.value.data.filter(row=>row.architecture?.input_modalities?.includes("image")).map(row=>row.id));
   const autoVision=autoCandidates(models).some(id=>vision.has(id));
   return models.filter(id=>id===smartAuto ? autoVision : vision.has(id));
 }
 return {limitAPI,list,available,autoCandidates,authorizedAuto,imageModels,currentPolicy:()=>policy,
   publish,fresh:()=>Date.now()<until};
}
