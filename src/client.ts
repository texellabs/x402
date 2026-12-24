// The client of x402 for Texel: an agent pays with its own wallet for each output, and since 0.3.0
// for the minutes of a computer and for each request to Texel Brain. It pays in USDG on Robinhood
// Chain, or since 0.2.0 in USDC on Base for an output and a request to Texel Brain, through the
// guard of Agent Wormhole unless it turns the guard off. Built on the stock client of x402
// (@x402/fetch). Texel pays the gas of every payment, so the wallet needs no ETH on either chain.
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
  ComputerEndedError,
  ComputerTimeoutError,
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
  /**
   * How long `make` waits for an output, and `startComputer` for its computer to run, in
   * milliseconds: 15 minutes unless set.
   */
  timeoutMs?: number;
  /**
   * How often `make` reads an output while it is being made, and `startComputer` its computer
   * while it starts, in milliseconds: 2 seconds unless set.
   */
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
  guard: GuardScans | null;
};

/** What the guard found in the price of one payment and in the answer of Texel to it. */
export type GuardScans = { price: GuardScan; answer: GuardScan };

/** A payment that Texel took, as its answer names it. */
export type Payment = {
  /** The transaction of the payment. */
  transaction: string;
  payer: string;
  /** The network the payment settled on, as CAIP-2. */
  network: string;
  /** What the payment moved, with its token, such as "0.007 USDG". */
  amount: string;
};

/** What the price of a computer is read for: its size and the minutes a payment buys. */
export type ComputerPriceRequest = {
  /** The size of the computer, such as "cpu-2", "cpu-4", or "cpu-8". */
  size: string;
  /** The minutes the payment buys ahead, a whole number from 10 to 1,440: 10 unless set. */
  minutes?: number;
};

/** The start of a computer over x402: its size, the minutes the payment buys, and its SSH key. */
export type ComputerRequest = ComputerPriceRequest & {
  /** The public SSH key the computer takes, as the line of a .pub file. Never a private key. */
  sshKey: string;
};

/** A computer of Texel paid with x402, as GET /computers/{id} answers it. */
export type Computer = {
  id: string;
  /** The size of the computer, such as "cpu-2". */
  size: string;
  status: "starting" | "running" | "ended";
  createdAt: string;
  runningAt: string | null;
  endedAt: string | null;
  /** Why it ended, such as "terminated" or "noCredits"; null until it ends. */
  endReason: string | null;
  /** The listed rate of its size, in micro-credits per hour. */
  rateMicrosPerHour: number;
  /** The credits it took so far, in micro-credits. */
  creditsMicros: number;
  /** The seconds it was billed so far. */
  paidSeconds: number;
  diskGb: number;
  /** Where SSH reaches it once it runs; null before that and after it ends. */
  ssh: { user: string; host: string; port: number } | null;
  /** How many SSH keys it took when it started. */
  sshKeyCount: number | null;
  /** The disk it opened: null, since a computer paid with x402 starts without a disk. */
  diskId: string | null;
  /** How long the credits of the paying wallet keep it running, in seconds; null once it ended. */
  creditsLastSeconds: number | null;
};

/** A computer whose minutes were paid for, with the payment. */
export type PaidComputer = Computer & {
  payment: Payment;
  /** What the guard found in the price and in the answer; null while the guard is off. */
  guard: GuardScans | null;
};

/** One message of a request to Texel Brain, as the chat API of OpenAI takes it. */
export type BrainMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | readonly unknown[];
  [field: string]: unknown;
};

/** A request to Texel Brain: the body of a chat completion of OpenAI, answered whole. */
export type BrainRequest = {
  messages: readonly BrainMessage[];
  /** The model: "texel-brain" unless set. */
  model?: string;
  max_tokens?: number;
  temperature?: number;
  /** The client answers whole replies only, so a stream throws before any request. */
  stream?: false;
  [field: string]: unknown;
};

/** The answer of Texel Brain, a chat completion of OpenAI, as Texel sent it. */
export type BrainCompletion = {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: { role: string; content: string | null; [field: string]: unknown };
    finish_reason: string | null;
    [field: string]: unknown;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  [field: string]: unknown;
};

/**
 * What paid for a request to Texel Brain. The tokens of the request take the Texel credits of the
 * paying wallet. Texel settles the payment only when those credits are too few for the request,
 * so a payment that does not settle moves no money, and what a settled payment does not use pays
 * for the next requests.
 */
export type BrainPayment = {
  /** Whether the payment settled and moved money. */
  settled: boolean;
  /** The transaction of the payment; "" when it did not settle. */
  transaction: string;
  payer: string;
  /** The network of the payment, as CAIP-2. */
  network: string;
  /** What the wallet signed for, the most a request can cost, such as "0.001377 USDG". */
  amount: string;
};

/** The whole answer of Texel Brain to one request, and what paid for it. */
export type BrainAnswer = {
  /** The words of the first choice; "" when it has none. */
  text: string;
  /** The answer as Texel sent it. */
  completion: BrainCompletion;
  payment: BrainPayment;
  /** What the guard found in the price and in the answer; null while the guard is off. */
  guard: GuardScans | null;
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
  /** What minutes of a computer cost over x402, read from the 402 of Texel. It pays nothing. */
  computerPrice(request: ComputerPriceRequest): Promise<Price>;
  /** Pays for minutes of a computer over x402, and waits until it runs with SSH. */
  startComputer(request: ComputerRequest): Promise<PaidComputer>;
  /** Reads a computer by its id, with no key. */
  computer(id: string): Promise<Computer>;
  /** Pays for more minutes of a computer that the wallet of the client runs. */
  addComputerMinutes(id: string, minutes: number): Promise<PaidComputer>;
  /** Ends a computer by its id, with no key. */
  endComputer(id: string): Promise<Computer>;
  /** Pays for one request to Texel Brain over x402, and returns its whole answer. */
  brain(request: BrainRequest): Promise<BrainAnswer>;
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

/** A payment that Texel took, with what Texel answered to it. */
type Paid<T> = {
  /** The answer of Texel, parsed from JSON. */
  body: T;
  /** The settle the answer names; null when the payment did not settle, as for Texel Brain. */
  settled: SettleResponse | null;
  /** The amount the wallet signed, in micros of its token. */
  amount: string | null;
  scans: GuardScans | null;
};

const defaultTimeoutMs = 15 * 60_000;
const defaultPollMs = 2_000;
const guardCodePattern = /X402-\d{3}/g;

/**
 * The public SSH key that a price of a computer is read with. Texel prices the minutes of a size
 * alone, and the 402 starts nothing, so no computer ever takes this key. It is the shape of a key
 * of Ed25519 with no real key behind it.
 */
const PRICE_SSH_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** Why a computer cannot be paid on Base, which takes outputs and Texel Brain alone. */
const COMPUTER_ON_ROBINHOOD =
  'A computer takes USDG on Robinhood Chain only. Pay for it with a client on the network "robinhood"';

/** The minutes a payment for a computer buys: 10 unless named, else a whole number of the limits. */
function minutesOf(value: unknown, required: boolean): number {
  const { minMinutes, maxMinutes, defaultMinutes } = texel.computers;
  if (value === undefined && !required) return defaultMinutes;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minMinutes ||
    value > maxMinutes
  ) {
    throw new Error(
      `minutes must be a whole number from ${minMinutes} to ${maxMinutes}, not ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/** The public SSH key of a computer, as the line of a .pub file; an error for a private key. */
function sshKeyOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      "Give the public SSH key the computer takes as sshKey: the line of a .pub file",
    );
  }
  const line = value.trim();
  if (line.includes("PRIVATE KEY") || line.startsWith("-----")) {
    throw new Error(
      "This is a private key, which never leaves your machine. Give the public key: the line of the .pub file",
    );
  }
  return line;
}

/** A segment of a path of the API, as a method puts an id into it. */
const segment = (id: string) => encodeURIComponent(id);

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

  /** Sends a request of JSON to Texel with a fetch: the paying one, or the plain one. */
  async function postJson(
    fetcher: typeof fetch,
    path: string,
    body: unknown,
  ): Promise<Response> {
    return fetcher(`${apiUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** Reads an answer of Texel to a request with no payment, such as a read with no key. */
  async function readAnswer<T>(answer: Response): Promise<T> {
    const body = await answer.text();
    if (!answer.ok) throw new TexelError(answer.status, messageOf(body));
    return parsed<T>(answer.status, body);
  }

  /** Pays for one request to Texel, sent to a path with a body, and reads what Texel answered. */
  async function paidPost<T>(path: string, request: unknown): Promise<Paid<T>> {
    const ready = await (paying ??= buildPaying());
    forget(ready.last);
    let answer: Response;
    try {
      answer = await postJson(ready.fetch, path, request);
    } catch (error) {
      throw refusedPayment(error, ready, on, capMicros);
    } finally {
      ready.guard?.release();
    }
    const body = await answer.text();
    const header = answer.headers.get(texel.headers.response);
    // A 402 that names a settle took the payment, as when Texel Brain settled it as credits and
    // still found too few for the request: its words say so, and it is no refused payment.
    if (answer.status === 402 && !header) {
      throw new PaymentRefusedError(messageOf(body));
    }
    if (!answer.ok) throw new TexelError(answer.status, messageOf(body));
    const scanOfAnswer = ready.guard?.delivery(ready.last.mimeType, {
      status: answer.status,
      contentType: answer.headers.get("content-type"),
      body,
    });
    return {
      body: parsed<T>(answer.status, body),
      settled: header ? decodePaymentResponseHeader(header) : null,
      amount: ready.last.amount ?? null,
      scans:
        ready.last.scan && scanOfAnswer
          ? { price: ready.last.scan, answer: scanOfAnswer }
          : null,
    };
  }

  /** What a request costs over x402 on the network of the client, read from the 402 of Texel. */
  async function priceOf(path: string, request: unknown): Promise<Price> {
    const answer = await postJson(baseFetch, path, request);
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
  }

  /** The amount a wallet signed, with its token, such as "0.007 USDG"; "" when none is known. */
  function amountText(amount: string | null): string {
    return amount && /^[0-9]+$/.test(amount)
      ? formatAmount(BigInt(amount), on.symbol)
      : "";
  }

  /** The payment of a paid request, as its settle names it. */
  function paymentOf(paid: Paid<unknown>): Payment {
    return {
      transaction: paid.settled?.transaction ?? "",
      payer: paid.settled?.payer ?? account.address,
      network: paid.settled?.network ?? on.network,
      amount: amountText(paid.amount),
    };
  }

  async function output(id: string): Promise<OutputJob> {
    return readAnswer<OutputJob>(
      await baseFetch(`${apiUrl}/outputs/${segment(id)}`),
    );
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

  function madeOutput(job: OutputJob, paid: Paid<OutputJob>): MadeOutput {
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
      fileUrl: `${apiUrl}/outputs/${segment(job.id)}/file`,
      payment: { ...paymentOf(paid), usdg: job.price.usdg },
      guard: paid.scans,
    };
  }

  /** Stops a computer that would pay on Base, before any request or signature. */
  function refuseComputerOffRobinhood(): void {
    if (on !== networks.robinhood) {
      throw new PriceRefusedError(COMPUTER_ON_ROBINHOOD);
    }
  }

  async function computer(id: string): Promise<Computer> {
    return readAnswer<Computer>(
      await baseFetch(`${apiUrl}/computers/${segment(id)}`),
    );
  }

  /**
   * Reads a computer until it runs with SSH, it ends, or the wait is over. A read that Texel could
   * not answer for a moment is read again, since the computer runs on: an error names its id.
   */
  async function waitForComputer(started: Computer): Promise<Computer> {
    const until = Date.now() + timeoutMs;
    let latest = started;
    for (;;) {
      if (latest.status === "running" && latest.ssh) return latest;
      if (latest.status === "ended") {
        throw new ComputerEndedError(
          latest.id,
          latest.endReason ?? "no reason given",
        );
      }
      if (Date.now() + pollMs > until) {
        throw new ComputerTimeoutError(latest.id);
      }
      await new Promise((done) => setTimeout(done, pollMs));
      try {
        latest = await computer(latest.id);
      } catch (error) {
        if (!(error instanceof TexelError) || error.status < 500) throw error;
      }
    }
  }

  return {
    address: account.address,

    async price(request) {
      return priceOf("/outputs", request);
    },

    async make(request) {
      const paid = await inTurn(() => paidPost<OutputJob>("/outputs", request));
      const job =
        paid.body.status === "making" ? await waitFor(paid.body.id) : paid.body;
      return madeOutput(job, paid);
    },

    output,

    async computerPrice(request) {
      refuseComputerOffRobinhood();
      return priceOf("/computers", {
        size: request.size,
        minutes: minutesOf(request.minutes, false),
        sshKey: PRICE_SSH_KEY,
      });
    },

    async startComputer(request) {
      refuseComputerOffRobinhood();
      const body = {
        size: request.size,
        minutes: minutesOf(request.minutes, false),
        sshKey: sshKeyOf(request.sshKey),
      };
      const paid = await inTurn(() => paidPost<Computer>("/computers", body));
      const running = await waitForComputer(paid.body);
      return { ...running, payment: paymentOf(paid), guard: paid.scans };
    },

    computer,

    async addComputerMinutes(id, minutes) {
      refuseComputerOffRobinhood();
      const body = { minutes: minutesOf(minutes, true) };
      const paid = await inTurn(() =>
        paidPost<Computer>(`/computers/${segment(id)}/minutes`, body),
      );
      return { ...paid.body, payment: paymentOf(paid), guard: paid.scans };
    },

    async endComputer(id) {
      return readAnswer<Computer>(
        await baseFetch(`${apiUrl}/computers/${segment(id)}/terminate`, {
          method: "POST",
        }),
      );
    },

    async brain(request) {
      if ((request as { stream?: unknown }).stream === true) {
        throw new Error(
          "The client answers whole replies of Texel Brain only: leave stream out, or use the stock client of x402 for a stream",
        );
      }
      if (!Array.isArray(request.messages) || request.messages.length === 0) {
        throw new Error("Send the messages of the request to Texel Brain");
      }
      const body = { ...request, model: request.model ?? texel.brain.model };
      const paid = await inTurn(() =>
        paidPost<BrainCompletion>(texel.brain.path, body),
      );
      const content = paid.body.choices?.[0]?.message?.content;
      return {
        text: typeof content === "string" ? content : "",
        completion: paid.body,
        payment: { settled: paid.settled !== null, ...paymentOf(paid) },
        guard: paid.scans,
      };
    },
  };
}

/** An answer of Texel parsed from JSON; an error that says so when it is not JSON. */
function parsed<T>(status: number, body: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new TexelError(
      status,
      `the answer is not JSON: ${body.slice(0, 200)}`,
    );
  }
}
