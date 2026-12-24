# @texellabs/x402

Pay [Texel](https://texel.run) with x402 from the wallet of your agent: AI outputs, computers
with SSH, and requests to Texel Brain. x402 pays for one HTTP request with one signed payment,
with no account and no API key. Your wallet pays in USDG on Robinhood Chain, or in USDC on Base
for an output and a request to Texel Brain.

Each payment goes through the guard of [Agent Wormhole](https://agentwormhole.com/docs) before
your wallet signs it. The guard holds the payment to the price that Texel sends. Your wallet signs
only that price, under a cap, to the one payee of Texel on the network of the payment:

| Network                                      | Token | Payee                         |
| -------------------------------------------- | ----- | ----------------------------- |
| Robinhood Chain (`eip155:4663`), the default | USDG  | The contract of Texel credits |
| Base (`eip155:8453`)                         | USDC  | The treasury of Texel         |

Anything else stops before a signature exists, so no money moves.

Texel pays the gas of every payment. Your wallet needs USDG on Robinhood Chain, or USDC on Base,
and no ETH on either chain.

## Install

```sh
npm install @texellabs/x402
```

The package needs Node.js 20 or later.

## Pay for an output

```js
import { writeFile } from "node:fs/promises";
import { createTexelX402 } from "@texellabs/x402";

const texel = createTexelX402({ privateKey: process.env.AGENT_KEY });

const output = await texel.make({
  model: "flux-schnell",
  prompt: "A GPU on a marble table",
});
await writeFile("gpu.jpg", output.bytes);
console.log(output.payment.transaction);
```

`make` sends the request, pays the price through the guard, and waits until the output is ready.
It returns the file, a link to the file, and the transaction of the payment.

The models, the fields of each request, and the prices are in the
[API docs of Texel](https://texel.run/docs#api).

## Read the price first

`price` reads the price of a request from Texel. It pays nothing.

```js
const price = await texel.price({
  model: "flux-schnell",
  prompt: "A GPU on a marble table",
});
console.log(price.amount); // for example "0.002936 USDG"
```

## Start a computer

A computer of Texel runs Linux with SSH, with Claude Code, Codex, OpenCode, and other agents
ready on it. One payment buys 10 to 1,440 minutes of it ahead, and it runs on them by the second.

```js
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";

// The public key the computer takes, from a .pub file: never a private key.
const sshKey = await readFile(`${homedir()}/.ssh/id_ed25519.pub`, "utf8");
const computer = await texel.startComputer({
  size: "cpu-2",
  minutes: 30,
  sshKey,
});
const { user, host, port } = computer.ssh;
console.log(`ssh ${user}@${host} -p ${port}`);
```

`startComputer` pays for the minutes through the guard, and waits until the computer runs with
SSH. Texel starts the computer before it settles the payment, so a computer that cannot start
moves no money.

- `size` is `"cpu-2"`, `"cpu-4"`, or `"cpu-8"`, for 2, 4, or 8 vCPUs. `minutes` is 10 unless set.
- `sshKey` is the line of a `.pub` file. The client refuses a private key before any request.
- `computerPrice({ size, minutes })` reads the price first. It pays nothing.
- `computer(id)` reads the computer with no key. `creditsLastSeconds` says how long the paid
  minutes last. The id works as the key to the computer, so keep it to your agent.
- `addComputerMinutes(id, minutes)` pays for more minutes, from the same wallet.
- `endComputer(id)` ends it. Copy your files off first, since its disk ends with it.
- What the computer does not run stays Texel credits of your wallet, to spend or to refund.
- A wallet runs two computers at once.
- A computer takes USDG on Robinhood Chain only. On a client with `network: "base"`, the computer
  methods that pay throw a `PriceRefusedError` and pay nothing.
- A long computer can cost more than the cap of 4 USDG. Set `maxPayment` to at least the price of
  the minutes you buy.

## Ask Texel Brain

Texel Brain is the AI model of Texel for agents. `brain` takes the body of a chat completion of
the OpenAI API and returns the whole answer:

```js
const answer = await texel.brain({
  messages: [{ role: "user", content: "Write a haiku about GPUs." }],
  max_tokens: 200,
});
console.log(answer.text);
```

Each request comes with a payment of the most a request can cost. Its tokens take the Texel
credits of your wallet, at the listed price per token. Texel settles the payment only when those
credits are too few for the request, so what one payment does not use pays for the next
requests, and they move no money. `payment.settled` says whether a payment settled.

- `model` is `"texel-brain"` unless set. The other fields of a chat completion, such as
  `max_tokens` and `temperature`, go to Texel Brain as they are.
- `brain` answers whole replies only. A request with `stream: true` throws before it is sent.
- It pays in USDG on Robinhood Chain, or in USDC on Base on a client with `network: "base"`.
- The guard also checks the words of the answer. `guard.answer` holds what it found, such as an
  instruction hidden in them.

## Pay in USDC on Base

To pay in USDC on Base, set `network` to `"base"`:

```js
const texel = createTexelX402({
  privateKey: process.env.AGENT_KEY,
  network: "base",
});
```

The price is the same on both networks. The payment goes to the treasury of Texel on Base.

- The credits of a payment on Base refund in USDG on Robinhood Chain, to the same address.
- Texel leaves Base out of its 402 when it cannot settle on Base for a moment. Then the client
  pays nothing and throws a `PriceRefusedError`. Try again later, or pay on Robinhood Chain.
- A computer, and a GPU rental over x402, take USDG on Robinhood Chain only.

## What the guard checks

| Check             | The guard refuses                                                                   |
| ----------------- | ----------------------------------------------------------------------------------- |
| Payee             | A payment to any address but the one payee of Texel on the network                  |
| Amount            | An amount that is not the price Texel sent, or that is more than the cap            |
| Token and network | Any token and any network but the ones of the `network` option                      |
| Time              | A signature that stays good for longer than the price asks                          |
| Kind of signature | An approval or a permit, which gives lasting power to spend, in place of a transfer |
| Text of the price | An instruction hidden in the text of the price, before your agent reads it          |

After the payment, the guard checks the answer of Texel. A second 402, an empty body, or a body
that does not parse is a finding.

The guard runs offline in the process of your agent. It sends nothing to Agent Wormhole or to
anyone else.

## Set a lower cap

The cap is 4 USDG, or 4 USDC on Base, unless you set another. 4 is more than the price of every
output of Texel and of the most a request to Texel Brain costs. The minutes of a computer can
cost more: set `maxPayment` to at least their price.

```js
const texel = createTexelX402({
  privateKey: process.env.AGENT_KEY,
  maxPayment: "0.5",
});
```

## Turn the guard off

```js
const texel = createTexelX402({
  privateKey: process.env.AGENT_KEY,
  guard: false,
});
```

With the guard off, the client still pays only the one payee of Texel on the network, in the
token of the network, under the cap. It does not check the signature or the text of the price.

## Options

| Option       | Type                    | Default                    | What it sets                                                           |
| ------------ | ----------------------- | -------------------------- | ---------------------------------------------------------------------- |
| `privateKey` | `0x` and 64 hex digits  | none                       | The key of the wallet that pays. Give this or `account`.               |
| `account`    | viem `LocalAccount`     | none                       | A viem account in place of a key.                                      |
| `network`    | `"robinhood"`, `"base"` | `"robinhood"`              | The network of the payments: USDG on Robinhood Chain, or USDC on Base. |
| `guard`      | boolean                 | `true`                     | The guard of Agent Wormhole.                                           |
| `maxPayment` | string, in USDG or USDC | `"4"`                      | The most that one payment may move.                                    |
| `timeoutMs`  | number                  | 15 minutes                 | How long `make` waits for an output, and `startComputer` for SSH.      |
| `pollMs`     | number                  | 2 seconds                  | How often `make` and `startComputer` read while they wait.             |
| `apiUrl`     | string                  | `https://texel.run/api/v1` | The API of Texel.                                                      |
| `fetch`      | function                | the global `fetch`         | The fetch that the client uses.                                        |

## What make returns

| Field                       | What it holds                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `id`                        | The id of the output. The id works as the key to read the output.                      |
| `model`, `kind`, `mimeType` | The model, the kind (image, video, voice, or 3d), and the type of the file.            |
| `bytes`                     | The file.                                                                              |
| `fileUrl`                   | The file at Texel. The link opens with no key for 24 hours.                            |
| `payment`                   | The transaction, the payer, the network, and the amount with its token.                |
| `guard`                     | What the guard found in the price and in the answer, or `null` while the guard is off. |

## What startComputer and brain return

`startComputer` and `addComputerMinutes` return the computer as Texel answers it, with two more
fields:

| Field                | What it holds                                                                          |
| -------------------- | -------------------------------------------------------------------------------------- |
| `id`, `size`         | The id of the computer, which works as the key to it, and its size.                    |
| `status`             | `"starting"`, `"running"`, or `"ended"`. `startComputer` returns once it runs.         |
| `ssh`                | `user`, `host`, and `port` for SSH while it runs.                                      |
| `creditsLastSeconds` | How long the credits of your wallet keep it running, in seconds.                       |
| `payment`            | The transaction, the payer, the network, and the amount with its token.                |
| `guard`              | What the guard found in the price and in the answer, or `null` while the guard is off. |

`brain` returns:

| Field        | What it holds                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------- |
| `text`       | The words of the answer.                                                                      |
| `completion` | The whole answer, as a chat completion of the OpenAI API, with its `usage`.                   |
| `payment`    | `settled`, the transaction or `""`, the payer, the network, and the amount the wallet signed. |
| `guard`      | What the guard found in the price and in the answer, or `null` while the guard is off.        |

## Errors

Each error says what happened and whether money moved.

| Error                  | What happened                                                                 | Did money move?                                                     |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GuardRefusedError`    | The guard refused the payment. `codes` holds its codes, such as `X402-503`.   | No.                                                                 |
| `PriceRefusedError`    | The price is not a price of Texel, is over the cap, or is not on the network. | No.                                                                 |
| `PaymentRefusedError`  | Texel refused the signed payment. `reason` holds the reason of Texel.         | No.                                                                 |
| `OutputFailedError`    | Texel took the payment, and the output failed.                                | Yes. The credits went back to your wallet, to spend or to refund.   |
| `OutputTimeoutError`   | The output was not ready when the wait ran out.                               | Yes. Read the output later with `output(id)`.                       |
| `ComputerEndedError`   | Texel took the payment, and the computer ended before it ran.                 | Yes. What it did not run stays credits of your wallet.              |
| `ComputerTimeoutError` | The computer was still starting when the wait ran out.                        | Yes. Read it with `computer(id)`, or end it with `endComputer(id)`. |
| `TexelError`           | Texel answered with an error. `status` holds the HTTP status.                 | Only when its words say so, or in a read after the payment.         |

To refund unused credits, sign in with the same wallet on [texel.run](https://texel.run).

## How a payment works

1. `make` sends `POST /outputs` with no key. Texel answers 402 with the price. `startComputer`
   and `brain` send their own requests the same way.
2. The guard checks the text of the price and holds the price for the signature.
3. The x402 client asks your wallet to sign. The guard checks the signature request against the
   price first.
4. `make` sends the request again with the signed payment.
5. Texel settles the payment on the network of the payment and starts the output. Texel starts a
   computer first and settles its payment after. Texel Brain settles a payment only when the
   credits of the wallet are too few for the request.
6. The guard checks the answer of Texel.
7. `make` reads the output until it is ready.

One client makes one payment at a time, because the guard holds one price at a time. The waits
for the outputs and the computers run at the same time. A request to Texel Brain holds the turn
until its answer arrives, so make one client for each request that runs at once.

## Without this package

The [x402 guide of Texel](https://texel.run/docs#x402) shows the same setup with the stock x402
client and the guard.

## Links

- [Texel](https://texel.run)
- [The x402 guide of Texel](https://texel.run/docs#x402)
- [Agent Wormhole](https://agentwormhole.com/docs)
- [x402](https://x402.org)

## Releases

GitHub Actions in this repository publishes each version from 0.1.1, with npm provenance.
The [changelog](CHANGELOG.md) lists what each version changed.

## License

MIT
