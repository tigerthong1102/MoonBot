import featured from "../../cloudflare/browser-app/featured-apps.json";

// Only open a known catalog entry. Never accept order IDs, credentials or actions in a link.
const destinations = ["zalo", "printer", "pos", "kiotviet", "sapo"] as const;

export function shopLinkTarget(hash: string) {
  return destinations.find(id => hash === "#counter-" + id);
}

export function shopSearchFromLink(hash: string) {
  const id = shopLinkTarget(hash);
  return id === "zalo" ? "Zalo" : id && "@counter-" + id;
}

// The fragment selects one reviewed card. Never treat it as consent or start OAuth from it.
export function connectorLinkTarget(hash: string) {
  return featured.find(card => hash === "#connect-" + card.slug);
}
