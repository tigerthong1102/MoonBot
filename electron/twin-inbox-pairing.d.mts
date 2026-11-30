type PairingTicket = { id: string; fingerprint: string; origin: string; expires: number };
export function createTwinInboxPairing(deps: {
  current(): boolean;
  profile(): Promise<unknown>;
  inbox(path: string, data?: object): Promise<unknown>;
  origin: string;
  now?: () => number;
}): { start(): Promise<PairingTicket>; confirm(id: string, fingerprint: string): Promise<boolean>; reset(): void };
