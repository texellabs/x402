// The guard of Agent Wormhole around the wallet (the npm package wormhole-x402, free and offline):
// the wallet signs only a payment that matches the price Texel sent, in the token of the network
// the agent picked, to the one payee of Texel there, under the cap. The client loads this file
// only while the guard is on.
import type { LocalAccount } from "viem/accounts";
import { inspectDelivery } from "wormhole-x402/delivery";
import {
  evmQuoteFromRequirements,
  guardEvmSigner,
  inspectQuoteText,
  type EvmPaymentQuote,
  type EvmPaymentRequirements,
} from "wormhole-x402/evm";
import type { TexelNetwork } from "./texel.ts";

/** What the guard found in one check: its decision and its codes, such as X402-208. */
export type GuardScan = {
  decision: "allow" | "refuse" | "abstain";
  codes: string[];
};

/** The answer of Texel to a payment, as the delivery check reads it. */
export type PaidAnswer = {
  status: number;
  contentType: string | null;
  body: string;
};

export type Guard = {
  /** The wallet inside the guard: it signs only what matches the quote it holds. */
  signer: LocalAccount;
  /** Scans the text of a 402 and, when it passes, holds the price as the quote of the signature. */
  hold(paymentRequired: unknown, requirements: object): GuardScan;
  /** Lets the quote go once its payment is made or refused. */
  release(): void;
  /** Checks the answer of Texel to a payment: no second 402, and a body that parses. */
  delivery(mimeType: string | undefined, answer: PaidAnswer): GuardScan;
};

function scanOf(verdict: {
  decision: GuardScan["decision"];
  findings: readonly { code: string }[];
}): GuardScan {
  return {
    decision: verdict.decision,
    codes: verdict.findings.map((finding) => finding.code),
  };
}

/**
 * The guard of one client, with the token, the payee, and the cap of Texel on the network of its
 * payments as its spending policy.
 */
export function createGuard(
  account: LocalAccount,
  on: TexelNetwork,
  capMicros: bigint,
): Guard {
  let quote: EvmPaymentQuote | null = null;
  const signer = guardEvmSigner(account, () => quote, {
    spendPolicy: {
      maxPerPayment: { [on.asset]: capMicros.toString() },
      payees: [on.payee],
    },
  });
  return {
    signer,
    hold(paymentRequired, requirements) {
      const scan = scanOf(inspectQuoteText(paymentRequired));
      quote =
        scan.decision === "allow"
          ? evmQuoteFromRequirements({
              ...requirements,
            } as EvmPaymentRequirements)
          : null;
      return scan;
    },
    release() {
      quote = null;
    },
    delivery(mimeType, answer) {
      return scanOf(inspectDelivery({ mimeType }, answer));
    },
  };
}
