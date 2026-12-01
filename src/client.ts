// The client of x402 for Texel: an agent pays for each output with its own wallet, in USDG on
// Robinhood Chain, or in USDC on Base since 0.2.0, through the guard of Agent Wormhole unless it
// turns the guard off. Built on the stock client of x402 (@x402/fetch). Texel pays the gas of every
// payment, so the wallet needs no ETH on either chain.
import { x402Client } from "@x402/core/client";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired, SettleResponse } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import type { Address, Hex } from "viem";
import { privateKeyToAccount, type LocalAccount } from "viem/accounts";
import {
  GuardRefusedError,
  OutputFailedError,
  OutputTimeoutError,
  PaymentRefusedError,
  PriceRefusedError,
  TexelError,
} from "./errors.ts";
import type { Guard, GuardScan } from "./guard.ts";
import { formatAmount, parseCap, refusalOf, sameAddress } from "./policy.ts";
import {
  networks,
  texel,
  type NetworkName,
  type TexelNetwork,
} from "./texel.ts";

export type TexelX402Options = {
  /** The private key of the wallet that pays, as 0x and 64 hex digits. Give this or `account`. */
  privateKey?: Hex;
  /** A viem account that signs typed data, in place of a private key. */
  account?: LocalAccount;
  /**
   * The network the wallet pays on: "robinhood" (USDG on Robinhood Chain) unless set, or "base"
   * (USDC on Base). Each client pays on one network.
   */
  network?: NetworkName;
  /** The guard of Agent Wormhole: on unless this is false. */
  guard?: boolean;
  /**
   * The most one payment may move, in the token of the network (USDG or USDC), such as "0.5": 4
   * unless set.
   */
  maxPayment?: string;
  /** How long `make` waits for an output, in milliseconds: 15 minutes unless set. */
  timeoutMs?: number;
  /** How often `make` reads an output while it is being made, in milliseconds: 2 seconds unless set. */
  pollMs?: number;
  /** The API of Texel: https://texel.run/api/v1 unless set. */
  apiUrl?: string;
  /** The fetch to use: the global fetch unless set. */
  fetch?: typeof fetch;
};

/** The body of a request for an output, as the API of Texel takes it. */
export type OutputRequest = {
  model: string;
  prompt?: string;
  width?: number;
  height?: number;
  aspectRatio?: "16:9" | "9:16" | "1:1";
  /** The length of a video, in seconds. */
  seconds?: number;
  /** The source image of a 3D asset, as a data URL. */
  image?: string;
};

/** What an output costs over x402 on the network of the client, as Texel sent it. */
export type Price = {
  /** The price with its token, such as "0.002936 USDG" or "0.002936 USDC". */
  amount: string;
  /** The price in micros of its token. */
  micros: bigint;
  /** The token of the payment. */
  token: "USDG" | "USDC";
  payee: Address;
  /** The network of the payment, as CAIP-2. */
  network: string;
  /** @deprecated Since 0.2.0, read `amount`, which this repeats. */
  usdg: string;
};

/** An output of Texel, as GET /outputs/{id} answers it. */
export type OutputJob = {
  id: string;
  model: string;
  prompt: string;
  createdAt: string;
  status: "making" | "ready" | "failed";
  price: { micros: number; usdg: string };
  free: boolean;
  failure?: string;
  output?: {
    kind: "image" | "video" | "voice" | "3d";
    mimeType: string;
    base64: string;
  };
};

/** An output that was paid for and made. */
export type MadeOutput = {
  id: string;
  model: string;
  kind: string;
  mimeType: string;
  /** The file itself. */
  bytes: Uint8Array;
  /** The file at Texel, which opens with no key for 24 hours. */
  fileUrl: string;
  payment: {
    transaction: string;
    payer: string;
    /** The network the payment settled on, as CAIP-2. */
    network: string;
    /** What the payment moved, with its token, such as "0.002936 USDC". */
    amount: string;
    /** @deprecated Since 0.2.0, read `amount`. The price of the output, as Texel reads it. */
    usdg: string;
  };
  /** What the guard found in the price and in the answer; null while the guard is off. */
  guard: { price: GuardScan; answer: GuardScan } | null;
};

export type TexelX402 = {
  /** The wallet that pays. */
  address: Address;
  /** What an output costs over x402, read from the 402 of Texel. It pays nothing. */
  price(request: OutputRequest): Promise<Price>;
  /** Pays for one output over x402, and waits until it is ready. */
  make(request: OutputRequest): Promise<MadeOutput>;
  /** Reads an output by its id, with no key. */
  output(id: string): Promise<OutputJob>;
};

/**
 * What the last price was: what the guard found in it, or why the client refused it, and the
 * amount the wallet was asked to sign.
 */
type LastPrice = {
  scan?: GuardScan;
  refusal?: string;
  mimeType?: string;
  amount?: string;
};

/** The paying side of a client, made at its first payment. */
type Paying = {
  fetch: typeof fetch;
  guard: Guard | null;
  /** The one object the hook of the stock client writes into, so it is never replaced. */
  readonly last: LastPrice;
};

/** Forgets the last price before the next payment, in place, where the hook still writes. */
function forget(last: LastPrice): void {
  delete last.scan;
  delete last.refusal;
  delete last.mimeType;
  delete last.amount;
}

/** A payment that Texel took, with the output it started. */
type Paid = {
  job: OutputJob;
  settled: SettleResponse | null;
  /** The amount the wallet signed, in micros of its token. */
  amount: string | null;
  scans: { price: GuardScan; answer: GuardScan } | null;
};

const defaultTimeoutMs = 15 * 60_000;
const defaultPollMs = 2_000;
const guardCodePattern = /X402-\d{3}/g;

function accountOf(options: TexelX402Options): LocalAccount {
  if (options.account && options.privateKey) {
    throw new Error("Give a privateKey or an account, not both");
  }
  if (options.account) return options.account;
  if (!options.privateKey || !/^0x[0-9a-fA-F]{64}$/.test(options.privateKey)) {
    throw new Error(
      "Give the private key of the wallet that pays, as 0x and 64 hex digits, or an account",
    );
  }
  return privateKeyToAccount(options.privateKey);
}

function networkOf(name: string | undefined): TexelNetwork {
  if (name === undefined) return networks.robinhood;
  if (!Object.hasOwn(networks, name)) {
    throw new Error(
      `The network is "robinhood" or "base", not ${JSON.stringify(name)}`,
    );
  }
  return networks[name as NetworkName];
}

/** Why Texel named no price on a network: Base leaves its 402 for a moment now and then. */
function noPriceOn(on: TexelNetwork): string {
  const words = `Texel asked for no payment in ${on.symbol} on ${on.chain} (${on.network})`;
  if (on === networks.robinhood) return words;
  return `${words}. Texel leaves ${on.chain} out of its 402 for a moment when it cannot settle there: try again later, or pay in USDG on Robinhood Chain`;
}

/** The message of an error answer of Texel: its own words when it gives them. */
function messageOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === "string") return parsed.error.message;
  } catch {
    // Not JSON: the start of the body says what happened.
  }
  return body.slice(0, 300);
}

/** Turns a failure of the stock client into an error that says why nothing was paid. */
function refusedPayment(
  error: unknown,
  paying: Paying,
  on: TexelNetwork,
  capMicros: bigint,
): unknown {
  const text =
    error instanceof Error
      ? `${error.message} ${String(error.cause ?? "")}`
      : String(error);
  const { scan, refusal } = paying.last;
  if (text.includes("x402-guard:")) {
    const codes = [...new Set(text.match(guardCodePattern) ?? [])];
    return new GuardRefusedError(
      `The guard refused the payment before a signature: ${codes.join(", ") || text.slice(0, 200)}`,
      codes,
    );
  }
  if (scan && scan.decision !== "allow") {
    return new GuardRefusedError(
      `The guard refused the text of the price: ${scan.codes.join(", ")}`,
      scan.codes,
    );
  }
  if (refusal) {
    return new PriceRefusedError(
      `Refused a price of no use to Texel: ${refusal}`,
    );
  }
  if (text.includes("rejected by spendControls")) {
    return new PriceRefusedError(
      `The price is more than the cap of ${formatAmount(capMicros, on.symbol)}`,
    );
  }
  if (text.includes("No network/scheme registered")) {
    return new PriceRefusedError(noPriceOn(on));
  }
  return error;
}

/** A client that pays Texel over x402 from one wallet. */
export function createTexelX402(options: TexelX402Options): TexelX402 {
  const account = accountOf(options);
  const on = networkOf(options.network);
  const apiUrl = (options.apiUrl ?? texel.apiUrl).replace(/\/+$/, "");
  const capMicros =
    options.maxPayment === undefined
      ? texel.capMicros
      : parseCap(options.maxPayment);
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const pollMs = options.pollMs ?? defaultPollMs;
  const baseFetch = options.fetch ?? globalThis.fetch;
  const guardOn = options.guard !== false;
  let paying: Promise<Paying> | null = null;
  let turn: Promise<unknown> = Promise.resolve();

  /** One payment at a time for each client, since the guard holds one quote at a time. */
  function inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = turn.then(task, task);
    turn = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function buildPaying(): Promise<Paying> {
    const guard = guardOn
      ? (await import("./guard.ts")).createGuard(account, on, capMicros)
      : null;
    const scheme = new ExactEvmScheme(
      toClientEvmSigner(guard ? guard.signer : account),
    );
    // The client registers the one network it pays on, so of the prices in a 402 it takes the one
    // on that network. The guard holds the cap while it is on; while it is off, the spend controls
    // of the stock client hold it for the token, and the client's own check holds the payee.
    const client = x402Client.fromConfig({
      schemes: [{ network: on.network, client: scheme }],
      spendControls: guard
        ? false
        : {
            allowedAssets: [
              {
                network: on.network,
                asset: on.asset,
                maxAmountPerPayment: capMicros.toString(),
              },
            ],
          },
    });
    const last: LastPrice = {};
    client.onBeforePaymentCreation(async (context) => {
      last.mimeType = context.paymentRequired.resource?.mimeType;
      last.amount = context.selectedRequirements.amount;
      if (!guard) {
        last.refusal =
          refusalOf(context.selectedRequirements, on, capMicros) ?? undefined;
        return last.refusal ? { abort: true, reason: last.refusal } : undefined;
      }
      last.scan = guard.hold(
        context.paymentRequired,
        context.selectedRequirements,
      );
      return last.scan.decision === "allow"
        ? undefined
        : { abort: true, reason: `the guard refused the text of the price` };
    });
    return { fetch: wrapFetchWithPayment(baseFetch, client), guard, last };
  }

  async function postOutput(
    fetcher: typeof fetch,
    request: OutputRequest,
  ): Promise<Response> {
    return fetcher(`${apiUrl}/outputs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  }

  async function payFor(request: OutputRequest): Promise<Paid> {
    const ready = await (paying ??= buildPaying());
    forget(ready.last);
    let answer: Response;
    try {
      answer = await postOutput(ready.fetch, request);
    } catch (error) {
      throw refusedPayment(error, ready, on, capMicros);
    } finally {
      ready.guard?.release();
    }
    const body = await answer.text();
    if (answer.status === 402) throw new PaymentRefusedError(messageOf(body));
    if (!answer.ok) throw new TexelError(answer.status, messageOf(body));
    const header = answer.headers.get(texel.headers.response);
    const scanOfAnswer = ready.guard?.delivery(ready.last.mimeType, {
      status: answer.status,
      contentType: answer.headers.get("content-type"),
      body,
    });
    return {
      job: JSON.parse(body) as OutputJob,
      settled: header ? decodePaymentResponseHeader(header) : null,
      amount: ready.last.amount ?? null,
      scans:
        ready.last.scan && scanOfAnswer
          ? { price: ready.last.scan, answer: scanOfAnswer }
          : null,
    };
  }

  async function output(id: string): Promise<OutputJob> {
    const answer = await baseFetch(
      `${apiUrl}/outputs/${encodeURIComponent(id)}`,
    );
    const body = await answer.text();
    if (!answer.ok) throw new TexelError(answer.status, messageOf(body));
    return JSON.parse(body) as OutputJob;
  }

  async function waitFor(id: string): Promise<OutputJob> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const job = await output(id);
      if (job.status !== "making") return job;
      if (Date.now() + pollMs > until) throw new OutputTimeoutError(id);
      await new Promise((done) => setTimeout(done, pollMs));
    }
  }

  function madeOutput(job: OutputJob, paid: Paid): MadeOutput {
    if (job.status === "failed") {
      throw new OutputFailedError(job.id, job.failure ?? "no reason given");
    }
    if (!job.output) {
      throw new TexelError(200, `the output ${job.id} is ready with no file`);
    }
    return {
      id: job.id,
      model: job.model,
      kind: job.output.kind,
      mimeType: job.output.mimeType,
      bytes: new Uint8Array(Buffer.from(job.output.base64, "base64")),
      fileUrl: `${apiUrl}/outputs/${encodeURIComponent(job.id)}/file`,
      payment: {
        transaction: paid.settled?.transaction ?? "",
        payer: paid.settled?.payer ?? account.address,
        network: paid.settled?.network ?? on.network,
        amount:
          paid.amount && /^[0-9]+$/.test(paid.amount)
            ? formatAmount(BigInt(paid.amount), on.symbol)
            : "",
        usdg: job.price.usdg,
      },
      guard: paid.scans,
    };
  }

  return {
    address: account.address,

    async price(request) {
      const answer = await postOutput(baseFetch, request);
      const body = await answer.text();
      if (answer.status !== 402) {
        throw new TexelError(answer.status, messageOf(body));
      }
      const header = answer.headers.get(texel.headers.required);
      if (!header) throw new TexelError(402, "the answer carries no price");
      const required: PaymentRequired = decodePaymentRequiredHeader(header);
      const accepted = required.accepts.find(
        (terms) =>
          terms.network === on.network && sameAddress(terms.asset, on.asset),
      );
      if (!accepted) throw new PriceRefusedError(noPriceOn(on));
      const micros = BigInt(accepted.amount);
      const amount = formatAmount(micros, on.symbol);
      return {
        amount,
        micros,
        token: on.symbol,
        payee: accepted.payTo as Address,
        network: accepted.network,
        usdg: amount,
      };
    },

    async make(request) {
      const paid = await inTurn(() => payFor(request));
      const job =
        paid.job.status === "making" ? await waitFor(paid.job.id) : paid.job;
      return madeOutput(job, paid);
    },

    output,
  };
}
