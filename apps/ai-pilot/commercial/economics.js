// Both inputs use cents. Referral accrual rounds down once per receipt.
// The first rate that pays at least margin + 1 cent exceeds the budget.
export function breakEvenCommission({ eligible, contribution, referral }) {
  const margin = contribution + referral;
  if (!Number.isSafeInteger(eligible) || eligible <= 0 || !Number.isSafeInteger(margin) || margin < 0)
    return null;
  if (margin >= eligible) return 10000;
  return Number(((BigInt(margin) + 1n) * 10000n - 1n) / BigInt(eligible));
}

export function estimatePeriod(
  { amount, allowance },
  { provider, use = 100, commissionBps = 1000, fundingBps = 550, fxBps = 0, tax = 0, refund = 0, support = 0, gateway = 0, disputeFee = 0 } = {},
) {
  const eligible = amount - tax - refund;
  const inference = Math.ceil((allowance * use) / 1e6);
  const funding = Math.ceil((inference * fundingBps) / 10000);
  const processing = provider === "dodo" ? 40 + Math.ceil((amount * 6) / 100) : 50 + Math.ceil((amount * 5) / 100);
  const referral = Math.floor(eligible * commissionBps / 10000);
  const fx = Math.ceil((amount * fxBps) / 10000);
  return {
    amount, eligible, inference, funding, processing, referral, fx, gateway, support, disputeFee,
    contribution: eligible - inference - funding - processing - referral - fx - gateway - support - disputeFee,
  };
}
