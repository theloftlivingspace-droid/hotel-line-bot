const assert = require("assert");
const { defaultBillMonth, recordBills } = require("../bill-history");
assert.strictEqual(defaultBillMonth(new Date("2026-08-31T04:00:00Z")), "2026-09");
assert.strictEqual(defaultBillMonth(new Date("2026-10-01T04:00:00Z")), "2026-10");
assert.strictEqual(defaultBillMonth(new Date("2026-12-31T04:00:00Z")), "2027-01");
const room = a => ({ 300: { roomNumber: "300", amount: a } });
const legacy = [{ month: "2026-10", rooms: [] }];
let h = recordBills(legacy, { billMonth: "2027-01", oldRooms: room(1), newRooms: room(2) });
assert.deepStrictEqual(h.map(x => x.month), ["2027-01", "ก่อน 2027-01", "2026-10"]);
h = recordBills(h, { billMonth: "2027-01", oldRooms: room(2), newRooms: room(3) });
assert.strictEqual(h.length, 3);
assert.strictEqual(h[0].rooms[0].amount, 3);
h = recordBills(h, { billMonth: "2027-02", oldRooms: room(3), newRooms: room(4) });
assert.deepStrictEqual(h.slice(0, 2).map(x => x.month), ["2027-02", "2027-01"]);
const { displayHistory } = require("../bill-history");
assert.deepStrictEqual(
  displayHistory([{ month: "2026-10" }, { month: "2027-01" }, { month: "2027-01", billMonth: "2027-01" }, { month: "ก่อน 2027-02" }]).map(x => x.month),
  ["2026-09", "2026-12", "2027-01", "ก่อน 2027-02"]);
console.log("bill-history ok");
