// @texellabs/x402: pay Texel with x402, from an agent's own wallet, through the guard of Agent
// Wormhole: AI outputs and requests to Texel Brain in USDG on Robinhood Chain or in USDC on Base,
// and computers in USDG on Robinhood Chain.
export {
  createTexelX402,
  type BrainAnswer,
  type BrainCompletion,
  type BrainMessage,
  type BrainPayment,
  type BrainRequest,
  type Computer,
  type ComputerPriceRequest,
  type ComputerRequest,
  type GuardScans,
  type MadeOutput,
  type OutputJob,
  type OutputRequest,
  type PaidComputer,
  type Payment,
  type Price,
  type TexelX402,
  type TexelX402Options,
} from "./client.ts";
export {
  ComputerEndedError,
  ComputerTimeoutError,
  GuardRefusedError,
  OutputFailedError,
  OutputTimeoutError,
  PaymentRefusedError,
  PriceRefusedError,
  TexelError,
} from "./errors.ts";
export type { GuardScan } from "./guard.ts";
export { texel, type NetworkName } from "./texel.ts";
