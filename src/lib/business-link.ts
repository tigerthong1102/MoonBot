// Only open a known catalog entry. Never accept order IDs, credentials or actions in a link.
const destinations = ["zalo", "printer", "pos", "kiotviet", "sapo"] as const;

export function shopLinkTarget(hash: string) {
  return destinations.find(id => hash === "#counter-" + id);
}

export function shopSearchFromLink(hash: string) {
  const id = shopLinkTarget(hash);
  return id === "zalo" ? "Zalo" : id && "@counter-" + id;
}
