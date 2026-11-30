// The client of x402 for Texel: an agent pays for each output with its own wallet, in USDG on
// Robinhood Chain, through the guard of Agent Wormhole unless it turns the guard off. Built on the
// stock client of x402 (@x402/fetch). Texel pays the gas of every payment, so the wallet needs no
// ETH.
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
import { formatUsdg, parseUsdg, refusalOf, sameAddress } from "./policy.ts";
import { texel } from "./texel.ts";

export type TexelX402Options = {
  /** The private key of the wallet that pays, as 0x and 64 hex digits. Give this or `account`. */
  privateKey?: Hex;
  /** A viem account that signs typed data, in place of a private key. */
  account?: LocalAccount;
  /** The guard of Agent Wormhole: on unless this is false. */
  guard?: boolean;
  /** The most one payment may move, in USDG, such as "0.5": 4 USDG unless set. */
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

/** What an output costs over x402, as Texel sent it. */
export type Price = {
  usdg: string;
  micros: bigint;
  payee: Address;
  network: string;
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
  payment: { transaction: string; payer: string; usdg: string };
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

/** What the last price was: what the guard found in it, or why the client refused it. */
type LastPrice = { scan?: GuardScan; refusal?: string; mimeType?: string };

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
}

/** A payment that Texel took, with the output it started. */
type Paid = {
  job: OutputJob;
  settled: SettleResponse | null;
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
      `The price is more than the cap of ${formatUsdg(capMicros)}`,
    );
  }
  if (text.includes("No network/scheme registered")) {
    return new PriceRefusedError(
      `The price asks for another network or scheme than USDG on ${texel.network}`,
    );
  }
  return error;
}

/** A client that pays Texel over x402 from one wallet. */
export function createTexelX402(options: TexelX402Options): TexelX402 {
  const account = accountOf(options);
  const apiUrl = (options.apiUrl ?? texel.apiUrl).replace(/\/+$/, "");
  const capMicros =
    options.maxPayment === undefined
      ? texel.capMicros
      : parseUsdg(options.maxPayment);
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
      ? (await import("./guard.ts")).createGuard(account, capMicros)
      : null;
    const scheme = new ExactEvmScheme(
      toClientEvmSigner(guard ? guard.signer : account),
    );
    // The guard holds the cap while it is on; while it is off, the spend controls of the stock
    // client hold it for USDG, and the client's own check holds the payee.
    const client = x402Client.fromConfig({
      schemes: [{ network: texel.network, client: scheme }],
      spendControls: guard
        ? false
        : {
            allowedAssets: [
              {
                network: texel.network,
                asset: texel.usdg,
                maxAmountPerPayment: capMicros.toString(),
              },
            ],
          },
    });
    const last: LastPrice = {};
    client.onBeforePaymentCreation(async (context) => {
      last.mimeType = context.paymentRequired.resource?.mimeType;
      if (!guard) {
        last.refusal =
          refusalOf(context.selectedRequirements, capMicros) ?? undefined;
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
      throw refusedPayment(error, ready, capMicros);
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
          terms.network === texel.network &&
          sameAddress(terms.asset, texel.usdg),
      );
      if (!accepted) {
        throw new PriceRefusedError(
          `Texel asked for no payment in USDG on ${texel.network}`,
        );
      }
      const micros = BigInt(accepted.amount);
      return {
        usdg: formatUsdg(micros),
        micros,
        payee: accepted.payTo as Address,
        network: accepted.network,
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
