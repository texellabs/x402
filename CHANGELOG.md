# Changelog

## 0.3.1

- The cap is 6 USDG a payment, or 6 USDC on Base, up from 4. The launch discount of Texel has
  ended, so its priciest output, a Seedance 2.5 video of 30 seconds, costs 5.40 USDG over x402.
- The cap now covers a day of the largest computer too, at 5.76 USDG. `maxPayment` sets another.

## 0.3.0

- `startComputer` pays for minutes of a computer of Texel, 10 to 1,440 of them, and waits until it
  runs with SSH. It takes the size, the minutes, and the public SSH key of the computer, and
  returns the computer with `ssh`, `creditsLastSeconds`, and the payment.
- `computerPrice` reads the price of the minutes of a computer and pays nothing. `computer` reads
  a computer and `endComputer` ends it, both with no key. `addComputerMinutes` pays for more
  minutes from the same wallet.
- A computer takes USDG on Robinhood Chain only: on Base, the computer methods that pay throw a
  `PriceRefusedError` before any request. The client refuses minutes out of 10 to 1,440, and a
  private key in place of the public one, before any request.
- `brain` pays for one request to Texel Brain, the AI model of Texel for agents, on either
  network, and returns its whole answer as a chat completion of the OpenAI API. Texel settles the
  payment only when the credits of the wallet are too few for the request, and `payment.settled`
  says whether it did. A request with `stream: true` throws before it is sent.
- The new errors `ComputerEndedError` and `ComputerTimeoutError` say what became of a paid
  computer that did not run.
- A 402 that names a settle, as when Texel Brain made a payment credits and still found too few,
  throws a `TexelError` with the words of Texel in place of a `PaymentRefusedError`.
- `texel.computers` holds the minutes a payment buys, and `texel.brain` the path and the model of
  Texel Brain.

## 0.2.0

- The option `network` sets the network of the payments: `"robinhood"` for USDG on Robinhood
  Chain (the default), or `"base"` for USDC on Base.
- On Base, the one payee is the treasury of Texel, `0x7FA91F28519b17AeD437e1cf1ee46f5ADf359EdD`.
  The guard and the check of the client hold each payment to the token and the payee of its
  network.
- When the 402 of Texel names no price on the network, the client throws a `PriceRefusedError`
  and pays nothing.
- `price` returns `amount` and `token`. The `payment` of `make` holds `network` and `amount`.
  `price.usdg` and `payment.usdg` stay, deprecated.
- `texel.base` holds the network, the token, and the payee of Texel on Base. The package exports
  the type `NetworkName`.

## 0.1.1

- GitHub Actions in this repository publishes each version from 0.1.1, through trusted
  publishing, with npm provenance.
- The build runs before every publish.

## 0.1.0

The first version.

- `createTexelX402` makes a client that pays Texel with x402 from one wallet.
- `price` reads the price of a request. `make` pays for one output and waits until it is ready.
  `output` reads an output by its id.
- The guard of Agent Wormhole (wormhole-x402 0.11.0) is on unless `guard` is `false`.
- The cap is 4 USDG a payment, more than the price of every output of Texel. `maxPayment` sets a
  lower cap.
- The only payee is the contract of Texel credits on Robinhood Chain,
  `0x0F9Ca8534Fe3E2282d3E483861319381219445f0`.
