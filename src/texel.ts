// The values of Texel that this client pays against. A test of the Texel workspace holds them
// equal to the values the gateway of Texel uses, and a change to any of them is a new version of
// this package. No imports, so anything can read this file.

export const texel = {
  /** The API of Texel. */
  apiUrl: "https://texel.run/api/v1",
  /** Robinhood Chain as CAIP-2, the network of every payment. */
  network: "eip155:4663",
  /** USDG on Robinhood Chain, the token of every payment. */
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  /** The contract of Texel credits, the one payee of every payment. */
  payee: "0x0F9Ca8534Fe3E2282d3E483861319381219445f0",
  /**
   * The most one payment may move unless the agent sets less, in micro-USDG: 4 USDG, above the
   * priciest output of Texel over x402 (a Seedance 2.5 video of 30 seconds, 3.78 USDG, on 30 Nov
   * 2026).
   */
  capMicros: 4_000_000n,
  /** The headers of x402 v2 over HTTP. */
  headers: {
    required: "PAYMENT-REQUIRED",
    signature: "PAYMENT-SIGNATURE",
    response: "PAYMENT-RESPONSE",
  },
} as const;

/** The decimals of USDG. */
export const USDG_DECIMALS = 6;
