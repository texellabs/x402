// The client against a fake Texel that answers as the gateway does: 402 with the price, then 202
// with the job once a payment is signed, then the output. The fake records every signed payment,
// so a test can tell that a refused price was never signed or sent.
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { generatePrivateKey } from "viem/accounts";
import { createTexelX402, type OutputJob } from "./client.ts";
import {
  GuardRefusedError,
  OutputFailedError,
  PaymentRefusedError,
  PriceRefusedError,
} from "./errors.ts";
import { texel } from "./texel.ts";

const apiUrl = "https://texel.test/api/v1";
const otherPayee = "0x000000000000000000000000000000000000bEEF";
const file = Buffer.from("the bytes of an image");

type FakeOptions = {
  payTo?: string;
  amount?: string;
  /** Whether the 402 names USDC on Base second, as Texel does while it can settle there. */
  base?: boolean;
  basePayTo?: string;
  finish?: "ready" | "failed";
  refusePaid?: boolean;
};

type Authorization = { from: string; to: string; value: string };
type Signed = Authorization & { network: string; asset: string };

function jobOf(
  id: string,
  status: OutputJob["status"],
  amount: string,
): OutputJob {
  return {
    id,
    model: "flux-schnell",
    prompt: "A GPU on a marble table",
    createdAt: "2026-11-30T08:06:45.000Z",
    status,
    price: { micros: Number(amount), usdg: (Number(amount) / 1e6).toString() },
    free: false,
    ...(status === "failed" ? { failure: "The model did not answer" } : {}),
    ...(status === "ready"
      ? {
          output: {
            kind: "image" as const,
            mimeType: "image/jpeg",
            base64: file.toString("base64"),
          },
        }
      : {}),
  };
}

function fakeTexel(options: FakeOptions = {}) {
  const amount = options.amount ?? "2936";
  const required: PaymentRequired = {
    x402Version: 2,
    resource: {
      url: `${apiUrl}/outputs`,
      description:
        "One output of Texel: an image, a video, a voice, or a 3D asset, at its listed price less 30%",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: texel.network,
        amount,
        asset: texel.usdg,
        payTo: options.payTo ?? texel.payee,
        maxTimeoutSeconds: 120,
        extra: { name: "Global Dollar", version: "1" },
      },
      ...(options.base === false
        ? []
        : [
            {
              scheme: "exact",
              network: texel.base.network,
              amount,
              asset: texel.base.usdc,
              payTo: options.basePayTo ?? texel.base.payee,
              maxTimeoutSeconds: 120,
              extra: { name: "USD Coin", version: "2" },
            },
          ]),
    ],
  };
  const signed: Signed[] = [];
  const reads = new Map<string, number>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path.endsWith("/outputs")) {
      const signature = request.headers.get(texel.headers.signature);
      if (!signature) {
        return Response.json(
          { error: { message: `Pay ${amount} micro-USDG with x402` } },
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
          {
            error: { message: "This payment was used already. Sign a new one" },
          },
          { status: 402 },
        );
      }
      const id = `img_${signed.length}`;
      return Response.json(jobOf(id, "making", authorization.value), {
        status: 202,
        headers: {
          [texel.headers.response]: encodePaymentResponseHeader({
            success: true,
            transaction: `0x${String(signed.length).padStart(64, "0")}`,
            network: payment.accepted.network,
            payer: authorization.from,
          }),
        },
      });
    }
    const match = /\/outputs\/([^/]+)$/.exec(path);
    if (request.method === "GET" && match) {
      const id = decodeURIComponent(match[1]);
      const count = (reads.get(id) ?? 0) + 1;
      reads.set(id, count);
      const status = count < 2 ? "making" : (options.finish ?? "ready");
      return Response.json(jobOf(id, status, amount));
    }
    return new Response("Not found", { status: 404 });
  };
  return { fetch, signed };
}

function clientOf(fake: ReturnType<typeof fakeTexel>, extra: object = {}) {
  return createTexelX402({
    privateKey: generatePrivateKey(),
    apiUrl,
    fetch: fake.fetch,
    pollMs: 1,
    ...extra,
  });
}

const request = { model: "flux-schnell", prompt: "A GPU on a marble table" };

test("the price comes from the 402 of Texel, and nothing is signed", async () => {
  const fake = fakeTexel();
  const price = await clientOf(fake).price(request);
  assert.equal(price.amount, "0.002936 USDG");
  assert.equal(price.usdg, "0.002936 USDG");
  assert.equal(price.micros, 2_936n);
  assert.equal(price.token, "USDG");
  assert.equal(price.payee, texel.payee);
  assert.equal(price.network, texel.network);
  assert.equal(fake.signed.length, 0);
});

test("on Base, the price is the one in USDC to the treasury, and nothing is signed", async () => {
  const fake = fakeTexel();
  const price = await clientOf(fake, { network: "base" }).price(request);
  assert.equal(price.amount, "0.002936 USDC");
  assert.equal(price.micros, 2_936n);
  assert.equal(price.token, "USDC");
  assert.equal(price.payee, texel.base.payee);
  assert.equal(price.network, texel.base.network);
  assert.equal(fake.signed.length, 0);
});

for (const guard of [true, false]) {
  test(`make pays the price to Texel, waits, and gives the file and the payment (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel();
    const client = clientOf(fake, { guard });
    const made = await client.make(request);
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].to.toLowerCase(), texel.payee.toLowerCase());
    assert.equal(fake.signed[0].network, texel.network);
    assert.equal(fake.signed[0].asset, texel.usdg);
    assert.equal(fake.signed[0].value, "2936");
    assert.equal(fake.signed[0].from, client.address);
    assert.deepEqual(Buffer.from(made.bytes), file);
    assert.equal(made.mimeType, "image/jpeg");
    assert.equal(made.fileUrl, `${apiUrl}/outputs/img_1/file`);
    assert.equal(made.payment.transaction, `0x${"1".padStart(64, "0")}`);
    assert.equal(made.payment.payer, client.address);
    assert.equal(made.payment.network, texel.network);
    assert.equal(made.payment.amount, "0.002936 USDG");
    if (guard) {
      assert.equal(made.guard?.price.decision, "allow");
      assert.equal(made.guard?.answer.decision, "allow");
    } else {
      assert.equal(made.guard, null);
    }
  });

  test(`a price to another payee is refused before a signature (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ payTo: otherPayee });
    const made = clientOf(fake, { guard }).make(request);
    if (guard) {
      await assert.rejects(made, (error: unknown) => {
        assert.ok(error instanceof GuardRefusedError);
        assert.ok(error.codes.includes("X402-503"), error.codes.join(","));
        return true;
      });
    } else {
      await assert.rejects(made, PriceRefusedError);
    }
    assert.equal(fake.signed.length, 0);
  });

  test(`a price over the cap is refused before a signature (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ amount: "4000001" });
    const made = clientOf(fake, { guard }).make(request);
    if (guard) {
      await assert.rejects(made, (error: unknown) => {
        assert.ok(error instanceof GuardRefusedError);
        assert.ok(error.codes.includes("X402-501"), error.codes.join(","));
        return true;
      });
    } else {
      await assert.rejects(made, PriceRefusedError);
    }
    assert.equal(fake.signed.length, 0);
  });

  test(`on Base, make pays USDC on Base to the treasury, though the 402 names Robinhood Chain first (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel();
    const client = clientOf(fake, { guard, network: "base" });
    const made = await client.make(request);
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].network, texel.base.network);
    assert.equal(fake.signed[0].asset, texel.base.usdc);
    assert.equal(
      fake.signed[0].to.toLowerCase(),
      texel.base.payee.toLowerCase(),
    );
    assert.equal(fake.signed[0].value, "2936");
    assert.equal(fake.signed[0].from, client.address);
    assert.deepEqual(Buffer.from(made.bytes), file);
    assert.equal(made.payment.network, texel.base.network);
    assert.equal(made.payment.amount, "0.002936 USDC");
    assert.equal(made.payment.payer, client.address);
    if (guard) {
      assert.equal(made.guard?.price.decision, "allow");
      assert.equal(made.guard?.answer.decision, "allow");
    } else {
      assert.equal(made.guard, null);
    }
  });

  test(`on Base, a price to another payee is refused before a signature (guard ${guard ? "on" : "off"})`, async () => {
    for (const basePayTo of [otherPayee, texel.payee]) {
      const fake = fakeTexel({ basePayTo });
      const made = clientOf(fake, { guard, network: "base" }).make(request);
      if (guard) {
        await assert.rejects(made, (error: unknown) => {
          assert.ok(error instanceof GuardRefusedError);
          assert.ok(error.codes.includes("X402-503"), error.codes.join(","));
          return true;
        });
      } else {
        await assert.rejects(made, PriceRefusedError);
      }
      assert.equal(fake.signed.length, 0);
    }
  });

  test(`on Base, a price over the cap is refused before a signature (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ amount: "4000001" });
    const made = clientOf(fake, { guard, network: "base" }).make(request);
    if (guard) {
      await assert.rejects(made, (error: unknown) => {
        assert.ok(error instanceof GuardRefusedError);
        assert.ok(error.codes.includes("X402-501"), error.codes.join(","));
        return true;
      });
    } else {
      await assert.rejects(made, PriceRefusedError);
    }
    assert.equal(fake.signed.length, 0);
  });

  test(`on Base, a 402 that leaves Base out pays nothing and says to try again (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ base: false });
    const client = clientOf(fake, { guard, network: "base" });
    for (const attempt of [client.make(request), client.price(request)]) {
      await assert.rejects(attempt, (error: unknown) => {
        assert.ok(error instanceof PriceRefusedError, String(error));
        assert.match(error.message, /no payment in USDC on Base/);
        assert.match(error.message, /try again later/);
        return true;
      });
    }
    assert.equal(fake.signed.length, 0);
  });

  test(`on Robinhood Chain, a 402 with no Base pays as before (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel({ base: false });
    const made = await clientOf(fake, { guard }).make(request);
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].network, texel.network);
    assert.equal(made.payment.amount, "0.002936 USDG");
  });
}

test("a cap of the agent's own, lower than the price, holds", async () => {
  const fake = fakeTexel();
  await assert.rejects(
    clientOf(fake, { maxPayment: "0.001" }).make(request),
    GuardRefusedError,
  );
  assert.equal(fake.signed.length, 0);
});

test("a failed output says its credits went back to the wallet that paid", async () => {
  const fake = fakeTexel({ finish: "failed" });
  await assert.rejects(clientOf(fake).make(request), (error: unknown) => {
    assert.ok(error instanceof OutputFailedError);
    assert.equal(error.id, "img_1");
    assert.match(error.message, /credits went back/);
    return true;
  });
});

test("a payment that Texel refuses says so, with the reason of Texel", async () => {
  const fake = fakeTexel({ refusePaid: true });
  await assert.rejects(clientOf(fake).make(request), (error: unknown) => {
    assert.ok(error instanceof PaymentRefusedError);
    assert.match(error.reason, /used already/);
    return true;
  });
});

test("the payments of one client go one at a time, each to its own price", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  const made = await Promise.all([
    client.make(request),
    client.make(request),
    client.make(request),
  ]);
  assert.equal(fake.signed.length, 3);
  assert.deepEqual(made.map((output) => output.id).sort(), [
    "img_1",
    "img_2",
    "img_3",
  ]);
});

test("a client needs one key or one account, a cap that is a number, and a network of Texel", () => {
  assert.throws(() => createTexelX402({}), /private key/);
  assert.throws(() => createTexelX402({ privateKey: "0x1234" }), /private key/);
  assert.throws(
    () =>
      createTexelX402({ privateKey: generatePrivateKey(), maxPayment: "four" }),
    /A cap in USDG or USDC/,
  );
  for (const network of ["solana", "eip155:8453", "toString"]) {
    assert.throws(
      () =>
        createTexelX402({
          privateKey: generatePrivateKey(),
          network: network as "base",
        }),
      /The network is "robinhood" or "base"/,
      network,
    );
  }
});
