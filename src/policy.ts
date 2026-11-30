// The client's own check of a price while the guard of Agent Wormhole is off: the payment goes to
// the contract of Texel credits, in USDG on Robinhood Chain, with the scheme "exact", and no more
// than the cap. Pure, so its tests need no wallet.
import { texel, USDG_DECIMALS } from "./texel.ts";

/** The fields of a payment that a 402 accepts, as the check reads them. */
export type PriceTerms = {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  amount: string;
};

const MICROS_PER_USDG = 10n ** BigInt(USDG_DECIMALS);

/** Whether two addresses are the same, in any mix of upper and lower case. */
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** "0.002936 USDG" or "4 USDG": micro-USDG with the decimals it needs. */
export function formatUsdg(micros: bigint): string {
  const whole = micros / MICROS_PER_USDG;
  const fraction = (micros % MICROS_PER_USDG)
    .toString()
    .padStart(USDG_DECIMALS, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction} USDG` : `${whole} USDG`;
}

/** Micro-USDG from USDG written as a number such as "0.5"; an error for anything else. */
export function parseUsdg(text: string): bigint {
  const match = /^([0-9]+)(?:\.([0-9]{1,6}))?$/.exec(text);
  if (!match) {
    throw new Error(
      `A cap in USDG is a number such as "0.5" with at most 6 decimals, not ${JSON.stringify(text)}`,
    );
  }
  const [, whole, fraction = ""] = match;
  const micros =
    BigInt(whole) * MICROS_PER_USDG +
    BigInt(fraction.padEnd(USDG_DECIMALS, "0"));
  if (micros === 0n) throw new Error("A cap in USDG must be more than 0");
  return micros;
}

/** Why a price is refused, or null when it is one of Texel's under the cap. */
export function refusalOf(terms: PriceTerms, capMicros: bigint): string | null {
  if (terms.scheme !== "exact") {
    return `the scheme ${terms.scheme} is not "exact"`;
  }
  if (terms.network !== texel.network) {
    return `the network ${terms.network} is not ${texel.network}`;
  }
  if (!sameAddress(terms.asset, texel.usdg)) {
    return `the token ${terms.asset} is not USDG`;
  }
  if (!sameAddress(terms.payTo, texel.payee)) {
    return `the payee ${terms.payTo} is not the contract of Texel credits`;
  }
  if (!/^[0-9]+$/.test(terms.amount)) {
    return `the amount ${terms.amount} is not a whole number of micro-USDG`;
  }
  const amount = BigInt(terms.amount);
  if (amount > capMicros) {
    return `${formatUsdg(amount)} is more than the cap of ${formatUsdg(capMicros)}`;
  }
  return null;
}
