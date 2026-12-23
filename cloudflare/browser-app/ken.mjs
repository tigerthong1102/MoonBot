import {freshLook} from "../../server/bot-look.ts";
import {animalArt} from "../../shared/bot-body.ts";
import {digest} from "./notes.mjs";

// Guest images are only a preview. Map a network to a starter drawing without
// storing an address, assigning a device ID or putting either in a public URL.
// A real workspace gets an independent draw on first creation (even on NAT).
export async function guestArtwork(ip,language,secret) {
  const seed=await digest(JSON.stringify(["guest-look-v1",secret,ip||"unknown"]));
  let offset=0;
  const pick=()=>{
    const start=offset;
    offset+=8;
    return Number.parseInt(seed.slice(start,offset),16)/0x100000000;
  };
  return animalArt(freshLook([],pick,language).mascotBody).src;
}

export function newLook(agents,language) {
  return freshLook(agents,Math.random,language);
}
