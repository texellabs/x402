import assert from "node:assert/strict";
import test from "node:test";
import { formatAmount, parseCap, refusalOf, sameAddress } from "./policy.ts";
import { networks, texel } from "./texel.ts";

const { robinhood, base } = networks;

const terms = {
  scheme: "exact",
  network: texel.network,
  asset: texel.usdg,
  payTo: texel.payee,
  amount: "2936",
};

const baseTerms = {
  scheme: "exact",
  network: texel.base.network,
  asset: texel.base.usdc,
  payTo: texel.base.payee,
  amount: "2936",
};

test("a price of Texel under the cap passes, in any case of its addresses", () => {
  assert.equal(refusalOf(terms, robinhood, texel.capMicros), null);
  assert.equal(
    refusalOf(
      {
        ...terms,
        asset: terms.asset.toLowerCase(),
        payTo: terms.payTo.toUpperCase().replace("0X", "0x"),
      },
      robinhood,
      texel.capMicros,
    ),
    null,
  );
});

test("a price of Texel on Base passes on Base, and only there", () => {
  assert.equal(refusalOf(baseTerms, base, texel.capMicros), null);
  assert.match(
    refusalOf(baseTerms, robinhood, texel.capMicros) ?? "",
    /network eip155:8453 is not eip155:4663/,
  );
  assert.match(
    refusalOf(terms, base, texel.capMicros) ?? "",
    /network eip155:4663 is not eip155:8453/,
  );
});

test("another payee, token, network, or scheme is refused, and says which", () => {
  const other = "0x000000000000000000000000000000000000bEEF";
  assert.match(
    refusalOf({ ...terms, payTo: other }, robinhood, texel.capMicros) ?? "",
    /payee .* is not the contract of Texel credits/,
  );
  assert.match(
    refusalOf({ ...terms, asset: other }, robinhood, texel.capMicros) ?? "",
    /token .* is not USDG on Robinhood Chain/,
  );
  assert.match(
    refusalOf({ ...terms, network: "eip155:1" }, robinhood, texel.capMicros) ??
      "",
    /network/,
  );
  assert.match(
    refusalOf({ ...terms, scheme: "upto" }, robinhood, texel.capMicros) ?? "",
    /scheme/,
  );
});

test("on Base, the contract of Texel credits or USDG is refused too", () => {
  assert.match(
    refusalOf({ ...baseTerms, payTo: texel.payee }, base, texel.capMicros) ??
      "",
    /payee .* is not the treasury of Texel on Base/,
  );
  assert.match(
    refusalOf({ ...baseTerms, asset: texel.usdg }, base, texel.capMicros) ?? "",
    /token .* is not USDC on Base/,
  );
});

test("a price over the cap, or an amount that is no whole number, is refused", () => {
  assert.match(
    refusalOf({ ...terms, amount: "4000001" }, robinhood, texel.capMicros) ??
      "",
    /4\.000001 USDG is more than the cap of 4 USDG/,
  );
  assert.match(
    refusalOf({ ...baseTerms, amount: "4000001" }, base, texel.capMicros) ?? "",
    /4\.000001 USDC is more than the cap of 4 USDC/,
  );
  assert.equal(
    refusalOf({ ...terms, amount: "4000000" }, robinhood, texel.capMicros),
    null,
  );
  assert.match(
    refusalOf({ ...terms, amount: "1.5" }, robinhood, texel.capMicros) ?? "",
    /whole number of micro-USDG/,
  );
});

test("amounts read and write with the decimals they need", () => {
  assert.equal(formatAmount(2_936n, "USDG"), "0.002936 USDG");
  assert.equal(formatAmount(4_000_000n, "USDC"), "4 USDC");
  assert.equal(formatAmount(3_780_000n, "USDG"), "3.78 USDG");
  assert.equal(parseCap("0.5"), 500_000n);
  assert.equal(parseCap("4"), 4_000_000n);
  assert.equal(parseCap("0.000001"), 1n);
});

test("a cap that is no number, or nothing, is an error", () => {
  for (const text of ["", "-1", "1.0000001", "four", "1e6", " 1"]) {
    assert.throws(() => parseCap(text), /A cap in USDG or USDC/, text);
  }
  assert.throws(() => parseCap("0"), /more than 0/);
});

test("addresses compare in any case", () => {
  assert.ok(sameAddress(texel.payee, texel.payee.toLowerCase()));
  assert.ok(!sameAddress(texel.payee, texel.usdg));
});

test("the networks name their own values of Texel", () => {
  assert.deepEqual(
    [robinhood.network, robinhood.asset, robinhood.payee],
    [texel.network, texel.usdg, texel.payee],
  );
  assert.deepEqual(
    [base.network, base.asset, base.payee],
    [texel.base.network, texel.base.usdc, texel.base.payee],
  );
});
