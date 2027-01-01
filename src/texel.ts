// The values of Texel that this client pays against. A test of the Texel workspace holds them
// equal to the values the gateway of Texel uses, and a change to any of them is a new version of
// this package. No imports, so anything can read this file.

export const texel = {
  /** The API of Texel. */
  apiUrl: "https://texel.run/api/v1",
  /** Robinhood Chain as CAIP-2, the network of every payment unless the agent picks Base. */
  network: "eip155:4663",
  /** USDG on Robinhood Chain, the token of every payment there. */
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  /** The contract of Texel credits, the one payee of every payment on Robinhood Chain. */
  payee: "0x0F9Ca8534Fe3E2282d3E483861319381219445f0",
  /**
   * USDC on Base, since 0.2.0: Texel takes it for an output, and since 0.3.0 for a request to
   * Texel Brain, at the same price, paid to the treasury of Texel on Base. The 402 of Texel names
   * Base second, after Robinhood Chain, and leaves Base out for a moment when Texel cannot settle
   * there.
   */
  base: {
    /** Base as CAIP-2. */
    network: "eip155:8453",
    /** USDC on Base. */
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    /** The treasury of Texel, the one payee of every payment on Base. */
    payee: "0x7FA91F28519b17AeD437e1cf1ee46f5ADf359EdD",
  },
  /**
   * The most one payment may move unless the agent sets another, in micro-USDG or micro-USDC: 6
   * since 0.3.1, above the priciest output of Texel over x402 (a Seedance 2.5 video of 30 seconds,
   * 5.40 USDG since 1 Jan 2027) and a day of its largest computer (5.76 USDG).
   */
  capMicros: 6_000_000n,
  /**
   * The minutes that one payment for a computer buys ahead, since 0.3.0: 10 to 1,440, a day, and
   * 10 when the agent names none. A computer takes USDG on Robinhood Chain only.
   */
  computers: {
    minMinutes: 10,
    maxMinutes: 1_440,
    defaultMinutes: 10,
  },
  /**
   * Texel Brain, the AI model of Texel for agents, since 0.3.0: the path of its chat completions
   * after the API, and the model a request names unless the agent names another.
   */
  brain: {
    path: "/serverless/texel-brain/v1/chat/completions",
    model: "texel-brain",
  },
  /** The headers of x402 v2 over HTTP. */
  headers: {
    required: "PAYMENT-REQUIRED",
    signature: "PAYMENT-SIGNATURE",
    response: "PAYMENT-RESPONSE",
  },
} as const;

/** The decimals of USDG and of USDC: an amount of either counts in micros. */
export const TOKEN_DECIMALS = 6;

/** The name an agent picks the network of its payments by. */
export type NetworkName = "robinhood" | "base";

/** One network that Texel takes x402 payments on: its chain, its token, and its one payee. */
export type TexelNetwork = {
  /** The network as CAIP-2. */
  network: `${string}:${string}`;
  /** The chain, as words name it. */
  chain: string;
  /** The token of every payment on it. */
  symbol: "USDG" | "USDC";
  /** The address of that token. */
  asset: string;
  /** The one payee of every payment on it. */
  payee: string;
  /** The payee, as words name it. */
  payeeName: string;
};

/** The networks of Texel by name, Robinhood Chain first, as the 402 of Texel names them. */
export const networks: Readonly<Record<NetworkName, TexelNetwork>> = {
  robinhood: {
    network: texel.network,
    chain: "Robinhood Chain",
    symbol: "USDG",
    asset: texel.usdg,
    payee: texel.payee,
    payeeName: "the contract of Texel credits",
  },
  base: {
    network: texel.base.network,
    chain: "Base",
    symbol: "USDC",
    asset: texel.base.usdc,
    payee: texel.base.payee,
    payeeName: "the treasury of Texel on Base",
  },
};
