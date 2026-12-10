import type { GroupMandate, GroupContextEntry } from "./twin-generated-message.mjs";
type PairingTicket = { id: string; fingerprint: string; origin: string; expires: number; exactAvailable: boolean; generatedAvailable?: boolean };
type Ref = { owner: string; id: string; origin: string };
type Room = { ref: string; id: string; kind: string; title: string; recipient?: string; delegatedGroup?: boolean; delegatedRef?: string; handle?: string };
type Grant = Ref & {
  pairing: string;
  lesson: string;
  question: string;
  answer: string;
  rooms: string[];
  expires: number;
};
type Provider = { key: string; name: string; model: string; destination: string; mandate?: GroupMandate };
type GeneratedStatus = { available: boolean; manageOnly?: boolean; owner?: string; local?: boolean; remote?: null | { id: string; enabled: boolean; expires: number; count: number; dailyLimit?: number; usedToday?: number; authorizedUntil?: number; leaseActive?: boolean } };
type Journal = { add(ref: Ref): void; remove(ref: Ref): void; list(owner: string, origin: string): Ref[] };
export function createTwinInboxPairing(deps: {
  current(): boolean;
  exactProfile?(): Promise<unknown>;
  generatedProfile?(choices?: boolean): Promise<unknown>;
  generate?(body: { id: string; revision: number; key: string; question: string; job: string; useProvider: true; release?: string; mandate?: GroupMandate; context?: GroupContextEntry[] }, signal: AbortSignal): Promise<{ answer: string }>;
  generatedJournal?: Journal;
  confirmGeneration?(input: { room: string; title: string; question: string; provider: Provider; mandate?:GroupMandate; context?:GroupContextEntry[]; signal: AbortSignal }): Promise<boolean>;
  reviewGenerated?(input: { room: string; title: string; question: string; answer: string; signal: AbortSignal }): Promise<boolean>;
  approveGenerated?(terms: { grant: Ref & { provider: Provider; expires: number; dailyLimit?: number }; chosen: Room[]; kinds: string[] }): Promise<boolean | { delegatedGroup: true } | { release: string; lesson: { question: string; answer: string; format: string } }>;
  profile(): Promise<unknown>;
  inbox(path: string, data?: object): Promise<unknown>;
  exactJournal?: Journal;
  approveExact?(terms: { grant: Grant; chosen: Room[]; all: boolean }): Promise<boolean>;
  origin: string;
  now?: () => number;
}): {
  start(): Promise<PairingTicket>;
  confirm(id: string, fingerprint: string): Promise<boolean>;
  reset(): void;
  generated: {
    choices(): Promise<{ rooms: Room[]; provider: Provider }>;
    whileOpen(): boolean;
    offer(provider: Provider, rooms: string[], dailyLimit?: number, mandate?: GroupMandate): Promise<boolean>;
    tick(): Promise<void>;
    reset(): void;
    recover(): Promise<unknown>;
    status(): Promise<GeneratedStatus>;
  };
  exact: {
    offer(lesson: string, rooms: string[]): Promise<boolean>;
    choices(): Promise<{ rooms: Room[]; lessons: { id: string; question: string }[] }>;
    status(): Promise<{ local: boolean; remote: null | { id: string; enabled: boolean; expires: number } }>;
    stop(): Promise<void>;
    tick(): Promise<void>;
  };
};
