// Computers over x402 against a fake Texel that answers as the gateway does: 402 with the price of
// the minutes, then 201 with the computer once a payment is signed, then the computer as it starts
// and runs. The fake records every request and every signed payment, so a test can tell that a
// refused start never reached Texel or was never signed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { generatePrivateKey } from "viem/accounts";
import { createTexelX402, type Computer } from "./client.ts";
import {
  ComputerEndedError,
  ComputerTimeoutError,
  GuardRefusedError,
  PaymentRefusedError,
  PriceRefusedError,
  TexelError,
} from "./errors.ts";
import { texel } from "./texel.ts";

const apiUrl = "https://texel.test/api/v1";
const sshKey =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrPO6PVgUPjxQ5zZ0aZBF2l7pPz6nKdJaL0x agent";
/** The micro-USDG of one minute of a computer of 2 vCPUs at its rate. */
const microsPerMinute = 1_000;

type FakeOptions = {
  /** What a start of any minutes costs, in micro-USDG; the minutes times 1,000 unless set. */
  amount?: string;
  /** How the computer starts: it runs on the second read unless it ends or stays starting. */
  start?: "runs" | "ends" | "staysStarting";
  /** The first read of the computer fails with 502, as a moment of the gateway can. */
  firstReadFails?: boolean;
  /** Texel answers 503 to a signed start, as when no computer is free: nothing settles. */
  noneFree?: boolean;
  /** Texel answers 402 to a signed payment for minutes, as for another wallet. */
  refuseMinutes?: boolean;
};

type Authorization = { from: string; to: string; value: string };
type Signed = Authorization & { network: string; asset: string };

function computerOf(
  id: string,
  status: Computer["status"],
  creditsLastSeconds: number | null,
): Computer {
  return {
    id,
    size: "cpu-2",
    status,
    createdAt: "2026-12-24T01:50:40.000Z",
    runningAt: status === "starting" ? null : "2026-12-24T01:51:30.000Z",
    endedAt: status === "ended" ? "2026-12-24T01:52:40.000Z" : null,
    endReason: status === "ended" ? "notStarted" : null,
    rateMicrosPerHour: 60_000,
    creditsMicros: 0,
    paidSeconds: 0,
    diskGb: 20,
    ssh:
      status === "running"
        ? { user: "root", host: "203.0.113.7", port: 22_042 }
        : null,
    sshKeyCount: 2,
    diskId: null,
    creditsLastSeconds,
  };
}

function requiredOf(path: string, amount: string): PaymentRequired {
  return {
    x402Version: 2,
    resource: {
      url: `${apiUrl}${path}`,
      description:
        "Minutes of a computer of Texel for AI agents: 2 to 8 vCPUs with SSH and the agents ready, billed by the second at its listed rate",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: texel.network,
        amount,
        asset: texel.usdg,
        payTo: texel.payee,
        maxTimeoutSeconds: 120,
        extra: { name: "Global Dollar", version: "1" },
      },
    ],
  };
}

function fakeTexel(options: FakeOptions = {}) {
  const signed: Signed[] = [];
  const bodies: { path: string; body: unknown }[] = [];
  const reads = new Map<string, number>();
  const ask = (path: string, minutes: number) => {
    const amount = options.amount ?? String(minutes * microsPerMinute);
    return Response.json(
      { error: { message: `Pay ${amount} micro-USDG with x402` } },
      {
        status: 402,
        headers: {
          [texel.headers.required]: encodePaymentRequiredHeader(
            requiredOf(path, amount),
          ),
        },
      },
    );
  };
  const settledHeader = (payment: Signed) => ({
    [texel.headers.response]: encodePaymentResponseHeader({
      success: true,
      transaction: `0x${String(signed.length).padStart(64, "0")}`,
      network: texel.network,
      payer: payment.from,
    }),
  });
  const signedOf = (request: Request): Signed | null => {
    const signature = request.headers.get(texel.headers.signature);
    if (!signature) return null;
    const payment = decodePaymentSignatureHeader(signature);
    const authorization = payment.payload.authorization as Authorization;
    const one = {
      ...authorization,
      network: payment.accepted.network,
      asset: payment.accepted.asset,
    };
    signed.push(one);
    return one;
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace("/api/v1", "");
    const body =
      request.method === "POST" ? await request.clone().text() : undefined;
    bodies.push({ path, body: body ? JSON.parse(body) : undefined });
    if (request.method === "POST" && path === "/computers") {
      const { minutes } = JSON.parse(body ?? "{}") as { minutes: number };
      const payment = signedOf(request);
      if (!payment) return ask(path, minutes);
      if (options.noneFree) {
        return Response.json(
          {
            error: { message: "No computer is free now. Nothing was charged" },
          },
          { status: 503 },
        );
      }
      return Response.json(
        computerOf(`cmp_${signed.length}`, "starting", minutes * 60),
        { status: 201, headers: settledHeader(payment) },
      );
    }
    const minutesPath = /^\/computers\/([^/]+)\/minutes$/.exec(path);
    if (request.method === "POST" && minutesPath) {
      const { minutes } = JSON.parse(body ?? "{}") as { minutes: number };
      const payment = signedOf(request);
      if (!payment) return ask(path, minutes);
      if (options.refuseMinutes) {
        return Response.json(
          {
            error: {
              message:
                "Only the wallet that runs this computer pays for its minutes",
            },
          },
          { status: 402 },
        );
      }
      return Response.json(
        computerOf(decodeURIComponent(minutesPath[1]), "running", 1_100),
        { headers: settledHeader(payment) },
      );
    }
    const ending = /^\/computers\/([^/]+)\/terminate$/.exec(path);
    if (request.method === "POST" && ending) {
      const ended = computerOf(decodeURIComponent(ending[1]), "ended", null);
      return Response.json({ ...ended, endReason: "terminated" });
    }
    const reading = /^\/computers\/([^/]+)$/.exec(path);
    if (request.method === "GET" && reading) {
      const id = decodeURIComponent(reading[1]);
      if (!id.startsWith("cmp_")) {
        return Response.json(
          { error: { message: "Not found" } },
          { status: 404 },
        );
      }
      const count = (reads.get(id) ?? 0) + 1;
      reads.set(id, count);
      if (options.firstReadFails && count === 1) {
        return new Response("Bad gateway", { status: 502 });
      }
      const start = options.start ?? "runs";
      if (start === "ends") return Response.json(computerOf(id, "ended", null));
      const runs = start === "runs" && count >= 2;
      return Response.json(computerOf(id, runs ? "running" : "starting", 540));
    }
    return new Response("Not found", { status: 404 });
  };
  return { fetch, signed, bodies };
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

test("the price of a computer comes from the 402 of Texel, and nothing is signed", async () => {
  const fake = fakeTexel();
  const price = await clientOf(fake).computerPrice({
    size: "cpu-2",
    minutes: 30,
  });
  assert.equal(price.amount, "0.03 USDG");
  assert.equal(price.micros, 30_000n);
  assert.equal(price.token, "USDG");
  assert.equal(price.payee, texel.payee);
  assert.equal(price.network, texel.network);
  assert.equal(fake.signed.length, 0);
  const asked = fake.bodies[0].body as { minutes: number; sshKey: string };
  assert.equal(asked.minutes, 30);
  assert.match(asked.sshKey, /^ssh-ed25519 /);
});

for (const guard of [true, false]) {
  test(`startComputer pays the minutes to Texel, waits until it runs, and gives SSH and the payment (guard ${guard ? "on" : "off"})`, async () => {
    const fake = fakeTexel();
    const client = clientOf(fake, { guard });
    const computer = await client.startComputer({
      size: "cpu-2",
      minutes: 10,
      sshKey,
    });
    assert.equal(fake.signed.length, 1);
    assert.equal(fake.signed[0].to.toLowerCase(), texel.payee.toLowerCase());
    assert.equal(fake.signed[0].network, texel.network);
    assert.equal(fake.signed[0].asset, texel.usdg);
    assert.equal(fake.signed[0].value, "10000");
    assert.equal(fake.signed[0].from, client.address);
    assert.equal(computer.id, "cmp_1");
    assert.equal(computer.status, "running");
    assert.deepEqual(computer.ssh, {
      user: "root",
      host: "203.0.113.7",
      port: 22_042,
    });
    assert.equal(computer.payment.transaction, `0x${"1".padStart(64, "0")}`);
    assert.equal(computer.payment.payer, client.address);
    assert.equal(computer.payment.network, texel.network);
    assert.equal(computer.payment.amount, "0.01 USDG");
    const started = fake.bodies.find(
      (each) => each.path === "/computers",
    )?.body;
    assert.deepEqual(started, { size: "cpu-2", minutes: 10, sshKey });
    if (guard) {
      assert.equal(computer.guard?.price.decision, "allow");
      assert.equal(computer.guard?.answer.decision, "allow");
    } else {
      assert.equal(computer.guard, null);
    }
  });

  test(`a computer over the cap of the agent is refused before a signature, and the cap of the client covers a day of any size (guard ${guard ? "on" : "off"})`, async () => {
    const day = { size: "cpu-8", minutes: 1_440, sshKey };
    const fake = fakeTexel({ amount: "5760000" });
    const refused = clientOf(fake, { guard, maxPayment: "5" }).startComputer(
      day,
    );
    if (guard) {
      await assert.rejects(refused, (error: unknown) => {
        assert.ok(error instanceof GuardRefusedError);
        assert.ok(error.codes.includes("X402-501"), error.codes.join(","));
        return true;
      });
    } else {
      await assert.rejects(refused, (error: unknown) => {
        assert.ok(error instanceof PriceRefusedError);
        assert.match(error.message, /more than the cap of 5 USDG/);
        return true;
      });
    }
    assert.equal(fake.signed.length, 0);
    const paid = await clientOf(fake, { guard }).startComputer(day);
    assert.equal(fake.signed.length, 1);
    assert.equal(paid.payment.amount, "5.76 USDG");
  });
}

test("startComputer buys 10 minutes when it names none", async () => {
  const fake = fakeTexel();
  const computer = await clientOf(fake).startComputer({
    size: "cpu-2",
    sshKey,
  });
  assert.equal(fake.signed[0].value, "10000");
  assert.equal(computer.payment.amount, "0.01 USDG");
  const started = fake.bodies.find((each) => each.path === "/computers")
    ?.body as { minutes: number };
  assert.equal(started.minutes, texel.computers.defaultMinutes);
});

test("minutes out of 10 to 1,440 stop before any request", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  for (const minutes of [9, 1_441, 10.5, 0, -10, Number.NaN, "30"]) {
    const bad = minutes as number;
    await assert.rejects(
      client.startComputer({ size: "cpu-2", minutes: bad, sshKey }),
      /minutes must be a whole number from 10 to 1440/,
      String(minutes),
    );
    await assert.rejects(
      client.computerPrice({ size: "cpu-2", minutes: bad }),
      /minutes must be a whole number from 10 to 1440/,
      String(minutes),
    );
    await assert.rejects(
      client.addComputerMinutes("cmp_1", bad),
      /minutes must be a whole number from 10 to 1440/,
      String(minutes),
    );
  }
  await assert.rejects(
    client.addComputerMinutes("cmp_1", undefined as unknown as number),
    /minutes must be a whole number/,
  );
  assert.equal(fake.bodies.length, 0);
  assert.equal(fake.signed.length, 0);
});

test("a private key, or no key, in sshKey stops before any request", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  for (const key of [
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----",
    "",
    undefined,
  ]) {
    await assert.rejects(
      client.startComputer({ size: "cpu-2", sshKey: key as string }),
      /SSH key|private key/,
    );
  }
  assert.equal(fake.bodies.length, 0);
});

test("a client on Base pays for no computer, and says a computer takes USDG on Robinhood Chain", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake, { network: "base" });
  for (const attempt of [
    client.computerPrice({ size: "cpu-2" }),
    client.startComputer({ size: "cpu-2", sshKey }),
    client.addComputerMinutes("cmp_1", 10),
  ]) {
    await assert.rejects(attempt, (error: unknown) => {
      assert.ok(error instanceof PriceRefusedError, String(error));
      assert.match(
        error.message,
        /A computer takes USDG on Robinhood Chain only/,
      );
      assert.doesNotMatch(error.message, /moment/);
      return true;
    });
  }
  assert.equal(fake.bodies.length, 0);
  assert.equal(fake.signed.length, 0);
});

test("a computer that ends before it runs says so, with its id and why", async () => {
  const fake = fakeTexel({ start: "ends" });
  await assert.rejects(
    clientOf(fake).startComputer({ size: "cpu-2", sshKey }),
    (error: unknown) => {
      assert.ok(error instanceof ComputerEndedError);
      assert.equal(error.id, "cmp_1");
      assert.equal(error.endReason, "notStarted");
      assert.match(error.message, /stays credits of the wallet that paid/);
      return true;
    },
  );
});

test("a computer still starting when the wait runs out says how to read or end it", async () => {
  const fake = fakeTexel({ start: "staysStarting" });
  await assert.rejects(
    clientOf(fake, { timeoutMs: 20 }).startComputer({ size: "cpu-2", sshKey }),
    (error: unknown) => {
      assert.ok(error instanceof ComputerTimeoutError);
      assert.equal(error.id, "cmp_1");
      assert.match(error.message, /endComputer\("cmp_1"\)/);
      return true;
    },
  );
});

test("a read that Texel cannot answer for a moment is read again while the computer starts", async () => {
  const fake = fakeTexel({ firstReadFails: true });
  const computer = await clientOf(fake).startComputer({
    size: "cpu-2",
    sshKey,
  });
  assert.equal(computer.status, "running");
});

test("a start that Texel cannot run answers its error, with no settle", async () => {
  const fake = fakeTexel({ noneFree: true });
  await assert.rejects(
    clientOf(fake).startComputer({ size: "cpu-2", sshKey }),
    (error: unknown) => {
      assert.ok(error instanceof TexelError);
      assert.equal(error.status, 503);
      assert.match(error.message, /Nothing was charged/);
      return true;
    },
  );
});

test("addComputerMinutes pays for more minutes, and the credits last longer", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  const more = await client.addComputerMinutes("cmp_7", 20);
  assert.equal(fake.signed.length, 1);
  assert.equal(fake.signed[0].value, "20000");
  assert.equal(more.id, "cmp_7");
  assert.equal(more.creditsLastSeconds, 1_100);
  assert.equal(more.payment.amount, "0.02 USDG");
  assert.equal(more.payment.transaction, `0x${"1".padStart(64, "0")}`);
  assert.equal(more.guard?.answer.decision, "allow");
  const asked = fake.bodies.filter((each) => each.path.endsWith("/minutes"));
  assert.deepEqual(
    asked.map((each) => each.body),
    [{ minutes: 20 }, { minutes: 20 }],
  );
});

test("minutes that Texel refuses for this wallet say so, and nothing moved", async () => {
  const fake = fakeTexel({ refuseMinutes: true });
  await assert.rejects(
    clientOf(fake).addComputerMinutes("cmp_7", 10),
    (error: unknown) => {
      assert.ok(error instanceof PaymentRefusedError);
      assert.match(error.reason, /Only the wallet that runs this computer/);
      return true;
    },
  );
});

test("computer reads and endComputer ends with no key and no payment", async () => {
  const fake = fakeTexel();
  const client = clientOf(fake);
  const read = await client.computer("cmp_3");
  assert.equal(read.id, "cmp_3");
  const ended = await client.endComputer("cmp_3");
  assert.equal(ended.status, "ended");
  assert.equal(ended.endReason, "terminated");
  assert.equal(ended.creditsLastSeconds, null);
  await assert.rejects(client.computer("ins_404"), (error: unknown) => {
    assert.ok(error instanceof TexelError);
    assert.equal(error.status, 404);
    return true;
  });
  assert.equal(fake.signed.length, 0);
});
