const prefix = "(?:ken(?:[:,] ?| ))?(?:hay |please )?(?:tao(?: cho (?:toi|minh))?|create(?: me| for me)?) ";
const subject = "(?:(?:ai )?agents?(?: */ *bots?)?|bots?)";
const icon = "(?:hinh|icons?|bieu tuong|avatars?|mascots?)";
const candidate = new RegExp("^"+prefix+"[+-]?[0-9]+(?:[.,][0-9]+)? (?:ai[ -]?)?(?:bots?|agents?)\\b");
const pattern = new RegExp("^"+prefix+"([1-9][0-9]{0,2}) "+subject+
  "(?: (?:(?:voi|with) )?"+icon+" (?:con )?([a-z -]{1,48}?)(?: het| tat ca)?| (?:all )?with (?:an? )?([a-z -]{1,48}) "+icon+")?[.!]?$");
const normalize = text => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replaceAll("đ","d").replace(/\s+/g," ");
const icons = {
  mouse:"🐭", buffalo:"🐃", tiger:"🐯", cat:"🐱", dragon:"🐉", snake:"🐍", horse:"🐴", goat:"🐐",
  monkey:"🐵", rooster:"🐓", dog:"🐶", pig:"🐷", rabbit:"🐰", dinosaur:"🦖", panda:"🐼", elephant:"🐘",
  lion:"🦁", fox:"🦊", bear:"🐻", dolphin:"🐬", giraffe:"🦒", penguin:"🐧", koala:"🐨", duck:"🦆",
  deer:"🦌", zebra:"🦓", rhino:"🦏", hippo:"🦛", kangaroo:"🦘", camel:"🐪", leopard:"🐆", wolf:"🐺",
  squirrel:"🐿️", raccoon:"🦝", hedgehog:"🦔", otter:"🦦", alpaca:"🦙", sheep:"🐑", cow:"🐮", donkey:"🫏",
  whale:"🐋", shark:"🦈", octopus:"🐙", turtle:"🐢", seal:"🦭", clownfish:"🐠", puffer:"🐡", goldfish:"🐟",
  crab:"🦀", lobster:"🦞", jellyfish:"🪼", starfish:"⭐", owl:"🦉", parrot:"🦜", eagle:"🦅", peacock:"🦚",
  flamingo:"🦩", swan:"🦢", pigeon:"🕊️", chick:"🐥", frog:"🐸", chameleon:"🦎", crocodile:"🐊", bee:"🐝",
  butterfly:"🦋", ladybug:"🐞", snail:"🐌", ant:"🐜", grasshopper:"🦗", caterpillar:"🐛", bat:"🦇", spider:"🕷️",
  beetle:"🪲", sloth:"🦥", hamster:"🐹", polar:"🐻‍❄️", beaver:"🦫", skunk:"🦨", gorilla:"🦍", unicorn:"🦄",
};

export function agentBatchCommand(text, animals) {
  const source = text.trim(), normalized = normalize(source.slice(0,256));
  if (!candidate.test(normalized)) return;
  if (source.length > 256 || /[\r\n\v\f\u0085\u2028\u2029]/.test(source)) return false;
  const match = pattern.exec(normalized), count = Number(match?.[1]);
  if (!match || count < 2 || count > 100) return false;
  const word = match[2] ?? match[3];
  if (!word) return {count,appearance:"🔀"};
  const matches = animals?.filter(([, , ...aliases]) => aliases.some(name=>normalize(name)===word));
  if (matches?.length !== 1) return false;
  const [key,label] = matches[0];
  return {count,mascotBody:"animal-"+key,appearance:(icons[key] ?? "🐾")+" "+label};
}

export async function agentBatchKey(account, generation, {count,mascotBody}) {
  const data = new TextEncoder().encode(JSON.stringify([account,generation,count,mascotBody]));
  const hash = await crypto.subtle.digest("SHA-256",data);
  return "startupbot-agent-batch-"+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
}
