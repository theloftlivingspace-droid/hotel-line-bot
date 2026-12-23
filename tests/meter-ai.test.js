const assert = require("assert");
const { normalizeMeter } = require("../meter-ai");
assert.deepStrictEqual(normalizeMeter({ reading: "05578", confidence: "high" }), { value: 5578, confidence: "high" });
assert.strictEqual(normalizeMeter({ reading: "5,578" }).value, 5578);
assert.strictEqual(normalizeMeter({ reading: "55?8" }).value, null);
assert.strictEqual(normalizeMeter({ reading: "5578.4" }).value, null);
assert.strictEqual(normalizeMeter(null).value, null);
console.log("meter-ai tests passed");
