import { commercialPlans, plans } from "./catalog.mjs";
import { configuredPrices } from "./paddle-base.mjs";
import { paddleApi, validatePrice } from "./paddle.mjs";
import { requireState as check } from "./periods.mjs";

export async function sandboxCatalog(api, create = false, legacy = false) {
  const catalog = { environment: "sandbox" };
  const products = await api("/products?status=active,archived&per_page=100");
  for (const p of legacy ? plans : commercialPlans) {
    const matches = products.filter((x) => x.name === p.name || x.custom_data?.startupbot === p.id);
    check(matches.length <= 1, "duplicate_product");
    let product = matches[0];
    if (!product && create)
      product = await api("/products", { name: p.name, tax_category: "saas", custom_data: { startupbot: p.id } });
    check(
      product?.name === p.name &&
        product.status === "active" &&
        product.custom_data?.startupbot === p.id &&
        /^pro_[a-z0-9]{26}$/.test(product.id),
      "product_review",
    );
    const prices = await api("/prices?status=active,archived&product_id=" + product.id);
    const classic = plans.find((plan) => plan.id === p.id);
    const original = !legacy && classic && prices.find((row) => row.unit_price?.amount === String(classic.amount));
    if (original) validatePrice(original, classic, product.id);
    const matching = prices.filter((row) => row !== original);
    check(matching.length <= 1, "price_review");
    let price = matching[0];
    if (!price && create)
      price = await api("/prices", {
        product_id: product.id,
        description: p.name + " monthly " + p.version,
        billing_cycle: { interval: p.interval, frequency: 1 },
        unit_price: { amount: String(p.amount), currency_code: p.currency },
        tax_mode: "external",
        quantity: { minimum: 1, maximum: 1 },
      });
    validatePrice(price, p, product.id);
    catalog[p.id] = original
      ? { product: product.id, price: original.id, commercialPrice: price.id }
      : { product: product.id, price: price.id };
  }
  configuredPrices(catalog);
  return catalog;
}
if (import.meta.main) {
  const api = paddleApi("sandbox", process.env.PADDLE_API_KEY);
  const args = process.argv.slice(2);
  check(args.every((arg) => ["create", "legacy"].includes(arg)), "sandbox_catalog");
  console.log(JSON.stringify(await sandboxCatalog(api, args.includes("create"), args.includes("legacy")), null, 2));
}
