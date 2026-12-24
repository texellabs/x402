// The errors of the client. Each says whether money moved, so an agent knows what to do next.

/** The guard of Agent Wormhole refused the payment before a signature existed: nothing moved. */
export class GuardRefusedError extends Error {
  /** The codes of the guard, such as X402-503 for a payee the policy does not allow. */
  readonly codes: readonly string[];

  constructor(message: string, codes: readonly string[]) {
    super(message);
    this.name = "GuardRefusedError";
    this.codes = codes;
  }
}

/**
 * The client refused a price that is not one of Texel's before a signature existed: another
 * payee, token, or network, or more than the cap. Nothing moved.
 */
export class PriceRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceRefusedError";
  }
}

/** Texel answered 402 to a signed payment, so it did not take it: nothing moved. */
export class PaymentRefusedError extends Error {
  /** The reason Texel gave. */
  readonly reason: string;

  constructor(reason: string) {
    super(`Texel refused the payment: ${reason}`);
    this.name = "PaymentRefusedError";
    this.reason = reason;
  }
}

/** Texel answered with an error that is no answer to a payment. */
export class TexelError extends Error {
  /** The HTTP status of the answer. */
  readonly status: number;

  constructor(status: number, message: string) {
    super(`Texel answered ${status}: ${message}`);
    this.name = "TexelError";
    this.status = status;
  }
}

/**
 * Texel took the payment, and the output failed. Its credits went back to the wallet that paid,
 * to spend or refund after signing in on texel.run.
 */
export class OutputFailedError extends Error {
  /** The id of the output. */
  readonly id: string;
  /** Why it failed, as Texel says. */
  readonly failure: string;

  constructor(id: string, failure: string) {
    super(
      `The output ${id} failed (${failure}); its credits went back to the wallet that paid`,
    );
    this.name = "OutputFailedError";
    this.id = id;
    this.failure = failure;
  }
}

/** The output was still being made when the wait ran out: read it later by its id. */
export class OutputTimeoutError extends Error {
  /** The id of the output. */
  readonly id: string;

  constructor(id: string) {
    super(
      `The output ${id} was still being made when the wait ran out; read it later with output("${id}")`,
    );
    this.name = "OutputTimeoutError";
    this.id = id;
  }
}

/**
 * Texel took the payment, and the computer ended before it ran, as when it could not start. What
 * it did not run stays credits of the wallet that paid, to spend or refund after signing in on
 * texel.run.
 */
export class ComputerEndedError extends Error {
  /** The id of the computer. */
  readonly id: string;
  /** Why it ended, as Texel says, such as "noCredits". */
  readonly endReason: string;

  constructor(id: string, endReason: string) {
    super(
      `The computer ${id} ended before it ran (${endReason}); what it did not run stays credits of the wallet that paid`,
    );
    this.name = "ComputerEndedError";
    this.id = id;
    this.endReason = endReason;
  }
}

/**
 * The computer was still starting when the wait ran out. It runs on the credits of the wallet that
 * paid from the moment it runs until it ends: read it later by its id, or end it.
 */
export class ComputerTimeoutError extends Error {
  /** The id of the computer. */
  readonly id: string;

  constructor(id: string) {
    super(
      `The computer ${id} was still starting when the wait ran out; read it later with computer("${id}"), or end it with endComputer("${id}")`,
    );
    this.name = "ComputerTimeoutError";
    this.id = id;
  }
}
