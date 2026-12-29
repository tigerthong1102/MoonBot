// The operator's own sell prices, never a vendor rate card.
export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
}

/** Keyed by `driver/model`, by model id, or `default`. */
export type PriceList = Record<string, ModelPrice>;

export interface PricedTurn {
  driverKind: string;
  model: string;
  input: number;
  output: number;
  cachedInput?: number;
}

export function priceFor(turn: Pick<PricedTurn, "driverKind" | "model">, prices: PriceList): ModelPrice | null {
  const driverKey = `${turn.driverKind}/${turn.model}`;
  const forDriver = Object.hasOwn(prices, driverKey) ? prices[driverKey] : undefined;
  const forModel = Object.hasOwn(prices, turn.model) ? prices[turn.model] : undefined;
  const fallback = Object.hasOwn(prices, "default") ? prices.default : undefined;
  return forDriver ?? forModel ?? fallback ?? null;
}

const clean = (value: number | undefined): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0);

// Keep rates and amounts in decimal form through multiplication and addition.
// Convert back to the ledger's number format only at the receipt boundary.
function decimal(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { units: BigInt(whole + fraction), power: Number(exponent) - fraction.length };
}

type Decimal = ReturnType<typeof decimal>;

function combine(terms: Decimal[]) {
  const power = Math.min(...terms.map(term => term.power));
  const units = terms.reduce((sum, term) => sum + term.units * 10n ** BigInt(term.power - power), 0n);
  return { units, power };
}

// Keep integer nanodollars on the common path. A rounded running balance
// can move a cap by one ULP, so preserve all digits until display, even
// when accumulated subtotals from different workers are combined.
export class UsdTotal {
  #nano = 0;
  #exact?: Decimal;

  static fromEstimate(units: bigint, power: number): UsdTotal {
    const amount = new UsdTotal();
    amount.#exact = { units, power };
    return amount;
  }

  #parts(): Decimal {
    return this.#exact ?? { units: BigInt(this.#nano), power: -9 };
  }

  add(value: number | UsdTotal): this {
    if (value === 0) return this;
    if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) throw new RangeError("Invalid receipt");
    if (!this.#exact) {
      const nano = typeof value === "number" ? Math.round(value * 1e9) : value.#nano;
      const exact = typeof value === "number" ? value <= 1e6 && nano / 1e9 === value : !value.#exact;
      if (exact && Number.isSafeInteger(this.#nano + nano)) {
        this.#nano += nano;
        return this;
      }
    }
    this.#exact = combine([this.#parts(), typeof value === "number" ? decimal(value) : value.#parts()]);
    return this;
  }

  get value(): number {
    return this.#exact ? Number(`${this.#exact.units}e${this.#exact.power}`) : this.#nano / 1e9;
  }

  // Most totals survive a JSON number round-trip. Only carry extra digits
  // when dropping them could change a later budget comparison.
  receipt(): { cost: number; costUsdExact?: string } {
    const cost = this.value;
    if (!Number.isFinite(cost) || (!this.#exact && cost <= 1e6)) return { cost };
    const parts = this.#parts();
    if (!combine([parts, decimal(-cost)]).units) return { cost };
    return { cost, costUsdExact: `${parts.units}e${parts.power}` };
  }

  static fromReceipt(cost: number, exact?: string): number | UsdTotal {
    if (!cost || typeof exact !== "string" || exact.length > 650) return cost;
    const match = /^([1-9]\d{0,639})e(-?\d{1,3})$/u.exec(exact);
    if (!match || Number(exact) !== cost) return cost;
    const power = Number(match[2]);
    if (power < -324 || power > 308) return cost;
    return UsdTotal.fromEstimate(BigInt(match[1]!), power);
  }

  reaches(limit: number): boolean {
    const display = this.value;
    if (display !== limit) return display > limit;
    if (!this.#exact && limit <= 1e6 && Math.round(limit * 1e9) / 1e9 === limit) return true;
    const { units, power } = decimal(limit);
    return combine([this.#parts(), { units: -units, power }]).units >= 0n;
  }
}

function charge(tokens: number, rate: number) {
  const count = decimal(tokens), price = decimal(rate);
  return { units: count.units * price.units, power: count.power + price.power };
}

export function billableFor(turn: PricedTurn, prices: PriceList): number | null {
  const amount = billableAmount(turn, prices);
  return amount instanceof UsdTotal ? amount.value : amount;
}

/** Use this amount for aggregation. Only display a single rounded number at the boundary. */
export function billableAmount(turn: PricedTurn, prices: PriceList): number | UsdTotal | null {
  const price = priceFor(turn, prices);
  if (!price) return null;
  const input = clean(turn.input);
  const cached = Math.min(clean(turn.cachedInput), input);
  const fresh = input - cached;
  const cachedRate = price.cachedInputPerMillion ?? price.inputPerMillion;
  const output = clean(turn.output);
  const rates = [price.inputPerMillion, cachedRate, price.outputPerMillion];
  if (!rates.every(rate => Number.isFinite(rate) && rate >= 0)) return null;
  if (Number.isSafeInteger(input) && Number.isSafeInteger(cached) && Number.isSafeInteger(output) &&
      rates.every(rate => rate <= 1e6 && Math.round(rate * 1e6) / 1e6 === rate)) {
    const units = fresh * Math.round(price.inputPerMillion * 1e6) + cached * Math.round(cachedRate * 1e6) +
      output * Math.round(price.outputPerMillion * 1e6);
    // Up to 15 decimal digits survive the number -> string round trip.
    if (units < 1e15) return units / 1e12;
    if (Number.isSafeInteger(units)) return UsdTotal.fromEstimate(BigInt(units), -12);
  }
  const { units, power } = combine([
    // Subtract the cached portion in decimal too, before applying its rate.
    charge(input, price.inputPerMillion),
    charge(-cached, price.inputPerMillion),
    charge(cached, cachedRate),
    charge(output, price.outputPerMillion),
  ]);
  return UsdTotal.fromEstimate(units, power - 6);
}
