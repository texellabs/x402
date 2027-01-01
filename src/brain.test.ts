// Texel Brain over x402 against a fake Texel that answers as the gateway does: 402 with the most a
// request can cost, on Robinhood Chain and on Base, then the whole answer once a payment is signed.
// Texel settles the payment only when the credits of the wallet are too few, so the fake answers
// with or without the header of a settle. It records every request and every signed payment.
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { generatePrivateKey } from "viem/accounts";
import { createTexelX402, type BrainCompletion } from "./client.ts";
import {
  GuardRefusedError,
  PaymentRefusedError,
  TexelError,
} from "./errors.ts";
import { texel } from "./texel.ts";

const apiUrl = "https://texel.test/api/v1";
/** The most a request to Texel Brain costs over x402, in micro-USDG or micro-USDC. */
const most = "1967";

type FakeOptions = {
  /** Whether the payment settles: only when the credits of the wallet are too few. */
  settles?: boolean;
  /** Texel refuses the signed payment, as one sent again. */
  refusePaid?: boolean;
  /** Texel settles the payment as credits and still finds too few, as with many requests at once. */
  shortAfterSettle?: boolean;
};

type Authorization = { from: string; to: string; value: string };
type Signed = Authorization & { network: string; asset: string };

const required: PaymentRequired = {
  x402Version: 2,
  resource: {
    url: `${apiUrl}${texel.brain.path}`,
    description:
      "One request to Texel Brain, the AI model of Texel for agents, at the most it can cost: its tokens take the Texel credits of the paying wallet, and the payment settles only when those credits are too few, so what a request does not use pays for the next",
    mimeType: "application/json",
  },
  accepts: [
    {
      scheme: "exact",
      network: texel.network,
      amount: most,
      asset: texel.usdg,
      payTo: texel.payee,
      maxTimeoutSeconds: 120,
      extra: { name: "Global Dollar", version: "1" },
    },
    {
      scheme: "exact",
      network: texel.base.network,
      amount: most,
      asset: texel.base.usdc,
      payTo: texel.base.payee,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    },
  ],
};

function completionOf(model: string): BrainCompletion {
  return {
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1_798_080_000,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "Paris is the capital of France.",
        },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 },
  };
}

function fakeTexel(options: FakeOptions = {}) {
  const signed: Signed[] = [];
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace("/api/v1", "");
    if (request.method !== "POST" || path !== texel.brain.path) {
      return new Response("Not found", { status: 404 });
    }
    const body = (await request.json()) as Record<string, unknown>;
    bodies.push(body);
    const signature = request.headers.get(texel.headers.signature);
    if (!signature) {
      return Response.json(
        { error: { message: `Pay ${most} micro-USDG with x402` } },
        {
          status: 402,
          headers: {
            [texel.headers.required]: encodePaymentRequiredHeader(required),
          },
        },
      );
    }
    const payment = decodePaymentSignatureHeader(signature);
    const authorization = payment.payload.authorization as Authorization;
    signed.push({
      ...authorization,
      network: payment.accepted.network,
      asset: payment.accepted.asset,
    });
    if (options.refusePaid) {
      return Response.json(
        { error: { message: "This payment was used already. Sign a new one" } },
        { status: 402 },
      );
    }
    const settle = {
      [texel.headers.response]: encodePaymentResponseHeader({
        success: true,
        transaction: `0x${String(signed.length).padStart(64, "0")}`,
        network: payment.accepted.network,
        payer: authorization.from,
      }),
    };
    if (options.shortAfterSettle) {
      return Response.json(
        {
          error: {
            message:
              "Your wallet runs more requests to Texel Brain at once than its credits cover. The payment became credits of your wallet: send this request again once one of the others ends",
            code: "insufficient_credits",
          },
        },
        { status: 402, headers: settle },
      );
    }
    return Response.json(completionOf(String(body.model)), {
      headers: options.settles ? settle : {},
    });
  };
  return { fetch, signed, bodies };
}

function clientOf(fake: ReturnType<typeof fakeTexel>, extra: object = {}) {
  return createTexelX402({
    privateKey: generatePrivateKey(),
    apiUrl,
    fetch: fake.fetch,
    ...extra,
  });
}

const question = {
  messages: [
    {
      role: "user" as const,
      content: "What is the capital of France? Answer in one sentence.",
    },
  ],
  max_tokens: 40,
};

for (const guard of [true, false]) {
  test(`brain signs the most a request costs, and a payment that settles names its transaction (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ settles: true });
    const client = clientOf(fake, { guard });
    const answer = await client.brain(question);
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].to.toLowerCase(), texel.payee.toLowerCase());
    assert.equal(fake.signed[0].network, texel.network);
    assert.equal(fake.signed[0].asset, texel.usdg);
    assert.equal(fake.signed[0].value, most);
    assert.equal(fake.signed[0].from, client.address);
    assert.equal(answer.text, "Paris is the capital of France.");
    assert.equal(answer.completion.usage?.total_tokens, 26);
    assert.deepEqual(answer.payment, {
      settled: true,
      transaction: `0x${"1".padStart(64, "0")}`,
      payer: client.address,
      network: texel.network,
      amount: "0.001967 USDG",
    });
    if (guard) {
      assert.equal(answer.guard?.price.decision, "allow");
      assert.equal(answer.guard?.answer.decision, "allow");
    } else {
      assert.equal(answer.guard, null);
    }
  });

  test(`a request that the credits of the wallet pay for moves no money, and says so (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ settles: false });
    const client = clientOf(fake, { guard });
    const answer = await client.brain(question);
    assert.equal(fake.signed.length, 1);
    assert.equal(answer.text, "Paris is the capital of France.");
    assert.deepEqual(answer.payment, {
      settled: false,
      transaction: "",
      payer: client.address,
      network: texel.network,
      amount: "0.001967 USDG",
    });
  });

  test(`on Base, brain signs USDC on Base to the treasury (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ settles: true });
    const client = clientOf(fake, { guard, network: "base" });
    const answer = await client.brain(question);
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].network, texel.base.network);
    assert.equal(fake.signed[0].asset, texel.base.usdc);
    assert.equal(
      fake.signed[0].to.toLowerCase(),
      texel.base.payee.toLowerCase(),
    );
    assert.equal(answer.payment.network, texel.base.network);
    assert.equal(answer.payment.amount, "0.001967 USDC");
  });

  test(`a cap below the most a request costs stops before a signature (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel();
    await assert.rejects(
      clientOf(fake, { guard, maxPayment: "0.001" }).brain(question),
      guard ? GuardRefusedError : /more than the cap of 0.001 USDG/,
    );
    assert.equal(fake.signed.length, 0);
  });
}

test("brain names texel-brain unless the request names a model, and sends the rest as it is", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  await client.brain(question);
  await client.brain({ ...question, model: "texel-brain", temperature: 0.2 });
  const paid = fake.bodies.filter((_, index) => index % 2 === 1);
  assert.deepEqual(paid[0], { ...question, model: texel.brain.model });
  assert.equal(paid[1].temperature, 0.2);
  assert.equal(paid[1].model, "texel-brain");
});

test("a stream, or no messages, stop before any request", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  await assert.rejects(
    client.brain({ ...question, stream: true } as unknown as typeof question),
    /whole replies/,
  );
  await assert.rejects(client.brain({ messages: [] }), /Send the messages/);
  assert.equal(fake.bodies.length, 0);
  assert.equal(fake.signed.length, 0);
});

test("a payment that Texel refuses says so, with the reason of Texel", async () => {
  const fake = fakeTexel({ refusePaid: true });
  await assert.rejects(clientOf(fake).brain(question), (error: unknown) => {
    assert.ok(error instanceof PaymentRefusedError);
    assert.match(error.reason, /used already/);
    return true;
  });
});

test("a 402 after a settle is no refused payment: its words say the payment became credits", async () => {
  const fake = fakeTexel({ shortAfterSettle: true });
  await assert.rejects(clientOf(fake).brain(question), (error: unknown) => {
    assert.ok(error instanceof TexelError);
    assert.ok(!(error instanceof PaymentRefusedError));
    assert.equal(error.status, 402);
    assert.match(error.message, /became credits of your wallet/);
    return true;
  });
});

test("the requests of one client go one at a time, each with its own payment", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  const answers = await Promise.all([
    client.brain(question),
    client.brain(question),
    client.brain(question),
  ]);
  assert.equal(fake.signed.length, 3);
  assert.equal(new Set(fake.signed.map((one) => one.value)).size, 1);
  assert.ok(answers.every((answer) => answer.text.includes("Paris")));
});
