import { isAnimalBody } from "../../shared/bot-body";

let displayed: string | undefined;

export function reserveAccountMascot(mascot: string | undefined) {
  displayed = mascot;
  return () => { displayed = undefined; };
}

export function newBotMascotHint() {
  return isAnimalBody(displayed) && typeof window !== "undefined" && !window.ogb?.remoteClient?.active
    ? { reservedMascot: displayed } : {};
}
