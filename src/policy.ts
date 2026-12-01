// The client's own check of a price while the guard of Agent Wormhole is off: the payment goes to
// the one payee of Texel on the network the agent picked, in the token of that network, with the
// scheme "exact", and no more than the cap. Pure, so its tests need no wallet.
import { TOKEN_DECIMALS, type TexelNetwork } from "./texel.ts";

/** The fields of a payment that a 402 accepts, as the check reads them. */
export type PriceTerms = {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  amount: string;
};

const MICROS_PER_TOKEN = 10n ** BigInt(TOKEN_DECIMALS);

/** Whether two addresses are the same, in any mix of upper and lower case. */
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** "0.002936 USDG" or "4 USDC": micros of a token, with the decimals they need. */
export function formatAmount(micros: bigint, symbol: string): string {
  const whole = micros / MICROS_PER_TOKEN;
  const fraction = (micros % MICROS_PER_TOKEN)
    .toString()
    .padStart(TOKEN_DECIMALS, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction} ${symbol}` : `${whole} ${symbol}`;
}

/** Micros from a cap written as a number such as "0.5"; an error for anything else. */
export function parseCap(text: string): bigint {
  const match = /^([0-9]+)(?:\.([0-9]{1,6}))?$/.exec(text);
  if (!match) {
    throw new Error(
      `A cap in USDG or USDC is a number such as "0.5" with at most 6 decimals, not ${JSON.stringify(text)}`,
    );
  }
  const [, whole, fraction = ""] = match;
  const micros =
    BigInt(whole) * MICROS_PER_TOKEN +
    BigInt(fraction.padEnd(TOKEN_DECIMALS, "0"));
  if (micros === 0n)
    throw new Error("A cap in USDG or USDC must be more than 0");
  return micros;
}

/** Why a price is refused, or null when it is one of Texel's on that network, under the cap. */
export function refusalOf(
  terms: PriceTerms,
  on: TexelNetwork,
  capMicros: bigint,
): string | null {
  if (terms.scheme !== "exact") {
    return `the scheme ${terms.scheme} is not "exact"`;
  }
  if (terms.network !== on.network) {
    return `the network ${terms.network} is not ${on.network}`;
  }
  if (!sameAddress(terms.asset, on.asset)) {
    return `the token ${terms.asset} is not ${on.symbol} on ${on.chain}`;
  }
  if (!sameAddress(terms.payTo, on.payee)) {
    return `the payee ${terms.payTo} is not ${on.payeeName}`;
  }
  if (!/^[0-9]+$/.test(terms.amount)) {
    return `the amount ${terms.amount} is not a whole number of micro-${on.symbol}`;
  }
  const amount = BigInt(terms.amount);
  if (amount > capMicros) {
    return `${formatAmount(amount, on.symbol)} is more than the cap of ${formatAmount(capMicros, on.symbol)}`;
  }
  return null;
}
