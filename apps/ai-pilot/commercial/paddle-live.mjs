import { requireState as check } from "./periods.mjs";

export async function checkMerchant(api) {
  const reviews = await api("/verifications?verification_type=onboarding");
  check(
    Array.isArray(reviews) && reviews.length === 1 && reviews[0]?.verification_type === "onboarding",
    "merchant_unverified",
  );
  const status = reviews[0].status;
  check(
    ["pending", "in_progress", "in_review", "action_required", "completed", "failed"].includes(status),
    "merchant_unverified",
  );
  check(status === "completed", "merchant_" + status);
}

export async function checkLiveCheckout(api, config) {
  check(config.environment === "live", "live_only");
  const origin = new URL(config.origin);
  check(origin.protocol === "https:" && !origin.port && origin.origin === config.origin, "origin");
  await checkMerchant(api);
  const domain = origin.hostname;
  const domains = await api("/checkout-domains?domain=" + encodeURIComponent(domain));
  // Paddle also returns ancestors and descendants of the requested hostname.
  check(
    Array.isArray(domains) &&
      domains.some((row) => row?.status === "approved" && (row.domain === domain || "www." + row.domain === domain)),
    "domain_unapproved",
  );
  const settings = await api("/settings/checkout-url");
  check(settings?.default_url === origin.origin + "/checkout", "checkout_destination");
  const tokens = await api("/client-tokens?status=active");
  check(
    /^live_[a-zA-Z0-9]+$/.test(config.clientToken) &&
      Array.isArray(tokens) &&
      tokens.some((row) => row?.status === "active" && row.token === config.clientToken),
    "client_token",
  );
}

export function acceptanceMapping(config) {
  check(config.environment === "live", "live_only");
  const { price, product } = config.acceptance ?? {};
  const mappings = [config.plus, config.super, config.ultra, config.acceptance];
  check(
    mappings.every((row) => /^pri_[a-z0-9]{26}$/.test(row?.price) && /^pro_[a-z0-9]{26}$/.test(row?.product)) &&
      new Set(mappings.map((row) => row.price)).size === mappings.length &&
      new Set(mappings.map((row) => row.product)).size === mappings.length,
    "acceptance_mapping",
  );
  return { price, product };
}

export async function checkDollarPrice(api, config) {
  const { price, product } = acceptanceMapping(config);
  const currencies = await api("/currencies");
  const usd = Array.isArray(currencies) ? currencies.filter((row) => row?.code === "USD") : [];
  check(
    usd.length === 1 && usd[0].decimal_places === 2 &&
      typeof usd[0].minimum_payment_amount === "string" &&
      /^[0-9]+$/.test(usd[0].minimum_payment_amount) &&
      Number(usd[0].minimum_payment_amount) > 0 && Number(usd[0].minimum_payment_amount) <= 100,
    "dollar_unavailable",
  );
  const item = await api("/products/" + product);
  check(
    item?.id === product && item.status === "active" && item.tax_category === "saas" &&
      item.custom_data?.startupbot === "founder-acceptance",
    "acceptance_product",
  );
  const rate = await api("/prices/" + price);
  check(
    rate?.id === price && rate.product_id === product && rate.status === "active" &&
      rate.type === "standard" && rate.billing_cycle === null && rate.trial_period === null &&
      rate.tax_mode === "internal" && rate.unit_price?.amount === "100" && rate.unit_price.currency_code === "USD" &&
      Array.isArray(rate.unit_price_overrides) && rate.unit_price_overrides.length === 0 &&
      rate.quantity?.minimum === 1 && rate.quantity.maximum === 1,
    "acceptance_price",
  );
  return { currency: "USD", cents: 100, taxIncluded: true, recurring: false };
}
