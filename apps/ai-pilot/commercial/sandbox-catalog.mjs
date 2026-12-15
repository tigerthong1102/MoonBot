import { plans } from "./catalog.mjs";
import { paddleApi, validatePrice } from "./paddle.mjs";
import { requireState as check } from "./periods.mjs";

export async function sandboxCatalog(api, create = false) {
  const catalog = { environment: "sandbox" };
  const products = await api("/products?status=active,archived&per_page=100");
  for (const p of plans) {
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
    check(prices.length <= 1, "price_review");
    let price = prices[0];
    if (!price && create)
      price = await api("/prices", {
        product_id: product.id,
        description: p.name + " monthly AI v1",
        billing_cycle: { interval: p.interval, frequency: 1 },
        unit_price: { amount: String(p.amount), currency_code: p.currency },
        tax_mode: "external",
        quantity: { minimum: 1, maximum: 1 },
      });
    validatePrice(price, p, product.id);
    catalog[p.id] = { product: product.id, price: price.id };
  }
  return catalog;
}
if (import.meta.main) {
  const api = paddleApi("sandbox", process.env.PADDLE_API_KEY);
  console.log(JSON.stringify(await sandboxCatalog(api, process.argv[2] === "create"), null, 2));
}
