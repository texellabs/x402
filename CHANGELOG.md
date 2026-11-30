# Changelog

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
