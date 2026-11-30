import assert from "node:assert/strict";
import test from "node:test";
import { formatUsdg, parseUsdg, refusalOf, sameAddress } from "./policy.ts";
import { texel } from "./texel.ts";

const terms = {
  scheme: "exact",
  network: texel.network,
  asset: texel.usdg,
  payTo: texel.payee,
  amount: "2936",
};

test("a price of Texel under the cap passes, in any case of its addresses", () => {
  assert.equal(refusalOf(terms, texel.capMicros), null);
  assert.equal(
    refusalOf(
      {
        ...terms,
        asset: terms.asset.toLowerCase(),
        payTo: terms.payTo.toUpperCase().replace("0X", "0x"),
      },
      texel.capMicros,
    ),
    null,
  );
});

test("another payee, token, network, or scheme is refused, and says which", () => {
  const other = "0x000000000000000000000000000000000000bEEF";
  assert.match(
    refusalOf({ ...terms, payTo: other }, texel.capMicros) ?? "",
    /payee/,
  );
  assert.match(
    refusalOf({ ...terms, asset: other }, texel.capMicros) ?? "",
    /token/,
  );
  assert.match(
    refusalOf({ ...terms, network: "eip155:8453" }, texel.capMicros) ?? "",
    /network/,
  );
  assert.match(
    refusalOf({ ...terms, scheme: "upto" }, texel.capMicros) ?? "",
    /scheme/,
  );
});

test("a price over the cap, or an amount that is no whole number, is refused", () => {
  assert.match(
    refusalOf({ ...terms, amount: "4000001" }, texel.capMicros) ?? "",
    /4\.000001 USDG is more than the cap of 4 USDG/,
  );
  assert.equal(
    refusalOf({ ...terms, amount: "4000000" }, texel.capMicros),
    null,
  );
  assert.match(
    refusalOf({ ...terms, amount: "1.5" }, texel.capMicros) ?? "",
    /whole number/,
  );
});

test("USDG reads and writes with the decimals it needs", () => {
  assert.equal(formatUsdg(2_936n), "0.002936 USDG");
  assert.equal(formatUsdg(4_000_000n), "4 USDG");
  assert.equal(formatUsdg(3_780_000n), "3.78 USDG");
  assert.equal(parseUsdg("0.5"), 500_000n);
  assert.equal(parseUsdg("4"), 4_000_000n);
  assert.equal(parseUsdg("0.000001"), 1n);
});

test("a cap that is no number of USDG, or nothing, is an error", () => {
  for (const text of ["", "-1", "1.0000001", "four", "1e6", " 1"]) {
    assert.throws(() => parseUsdg(text), /A cap in USDG/, text);
  }
  assert.throws(() => parseUsdg("0"), /more than 0/);
});

test("addresses compare in any case", () => {
  assert.ok(sameAddress(texel.payee, texel.payee.toLowerCase()));
  assert.ok(!sameAddress(texel.payee, texel.usdg));
});
