const assert = require("assert");
const MR = require("../meter-readings.js");

// ── อัตรา ──
assert.strictEqual(MR.rate({}), 10);
assert.strictEqual(MR.rate({ ELECTRIC_RATE_PER_UNIT: "8.5" }), 8.5);
assert.strictEqual(MR.rate({ ELECTRIC_RATE_PER_UNIT: "abc" }), 10);

// ── เพิ่มเลข: เรียงวันที่, แทนที่วัน+ประเภทเดียวกัน, ห้ามเลขต่ำกว่าก่อนหน้า ──
let r = MR.addReading([], { type: "checkin", date: "2026-12-22", value: 5578 });
assert.ok(r.ok); assert.strictEqual(r.readings.length, 1);
r = MR.addReading(r.readings, { type: "month", date: "2026-12-31", value: 5700 });
assert.ok(r.ok);
r = MR.addReading(r.readings, { type: "checkout", date: "2027-01-22", value: 5880 });
assert.ok(r.ok); assert.deepStrictEqual(r.readings.map((x) => x.type), ["checkin", "month", "checkout"]);
const lower = MR.addReading(r.readings, { type: "month", date: "2027-01-15", value: 5600 }); // ต่ำกว่า 5700 ก่อนหน้า
assert.strictEqual(lower.ok, false); assert.strictEqual(lower.error, "lower_than_previous");
const higher = MR.addReading(r.readings, { type: "month", date: "2026-12-31", value: 5900 });  // แก้เลขเดิมเป็นสูงกว่าเลขถัดไป (5880)
assert.strictEqual(higher.ok, false);
const fix = MR.addReading(r.readings, { type: "month", date: "2026-12-31", value: 5710 });     // แก้ไขที่ถูกต้อง = แทนที่ ไม่เบิ้ล
assert.ok(fix.ok); assert.strictEqual(fix.readings.length, 3); assert.strictEqual(fix.readings[1].value, 5710);
assert.strictEqual(MR.addReading([], { type: "x", date: "2026-12-22", value: 1 }).error, "bad_type");
assert.strictEqual(MR.addReading([], { type: "month", date: "22/12/2026", value: 1 }).error, "bad_date");
assert.strictEqual(MR.addReading([], { type: "month", date: "2026-12-22", value: 12.5 }).error, "bad_value");
assert.strictEqual(MR.addReading([], { type: "month", date: "2026-12-22", value: -1 }).error, "bad_value");

// ── ช่วงคิดเงิน + ยอด ──
const segs = MR.segments(fix.readings, 10);
assert.strictEqual(segs.length, 2);
assert.deepStrictEqual([segs[0].from, segs[0].to, segs[0].units, segs[0].amount], ["2026-12-22", "2026-12-31", 132, 1320]);
assert.deepStrictEqual([segs[1].from, segs[1].to, segs[1].units, segs[1].amount, segs[1].endType], ["2026-12-31", "2027-01-22", 170, 1700, "checkout"]);
assert.strictEqual(MR.segments([{ type: "checkin", date: "2026-12-22", value: 1 }], 10).length, 0);

// ── ทำเครื่องหมายส่งคำขอแล้ว (ที่ช่วงสิ้นสุดด้วยเลขนั้น) ──
const b = MR.setBilled(fix.readings, "2026-12-31", "month", true);
assert.ok(b.ok); assert.strictEqual(MR.segments(b.readings, 10)[0].billed, true); assert.strictEqual(MR.segments(b.readings, 10)[1].billed, false);
assert.strictEqual(MR.setBilled(fix.readings, "2030-01-01", "month", true).error, "not_found");
assert.strictEqual(MR.removeReading(fix.readings, "2026-12-31", "month").length, 2);

// ── ข้อความไว้ส่งใน Resolution Center ──
assert.strictEqual(MR.requestText("205", segs[0], 10), "Electricity, room 205, 2026-12-22 to 2026-12-31: meter 5578 → 5710 = 132 units × THB10 = THB1,320");

// ── งานจดมิเตอร์ของวัน ──
const stays = [{ room: "205", guest: "A", checkIn: "2026-12-22", checkOut: "2027-01-22" }, { room: "204", guest: "B", checkIn: "2026-12-20", checkOut: "2027-01-31" }];
const t = (d, by) => MR.tasksForDate(stays, d, by || {});
assert.deepStrictEqual(t("2026-12-22").map((x) => [x.room, x.type, x.done]), [["205", "checkin", false]]);
assert.deepStrictEqual(t("2026-12-31").map((x) => [x.room, x.type]), [["204", "month"], ["205", "month"]]);
assert.deepStrictEqual(t("2027-01-22").map((x) => [x.room, x.type]), [["205", "checkout"]]);
assert.deepStrictEqual(t("2026-12-25"), []);
assert.strictEqual(t("2026-12-22", { "205|2026-12-22": [{ type: "checkin", date: "2026-12-22", value: 5578 }] })[0].done, true);
assert.strictEqual(MR.tasksForDate([{ room: "204", guest: "B", checkIn: "2026-12-31", checkOut: "2027-02-05" }], "2026-12-31", {})[0].type, "checkin"); // เช็คอินวันสิ้นเดือน = งานเช็คอิน ไม่ซ้ำ
assert.strictEqual(MR.lastDayOfMonth("2028-02-10"), "2028-02-29");
assert.strictEqual(MR.lastDayOfMonth("2026-12-05"), "2026-12-31");

// ── รูปถ่ายมิเตอร์ ──
{
  const base = MR.addReading([], { type: "checkin", date: "2026-12-22", value: 5578 }).readings;
  assert.strictEqual(base[0].photo, "");
  const p = MR.setPhoto(base, "2026-12-22", "checkin", "1AbC_dEf-123456");
  assert.ok(p.ok); assert.strictEqual(p.readings[0].photo, "1AbC_dEf-123456");
  assert.strictEqual(MR.setPhoto(base, "2026-12-22", "checkin", "bad id!").error, "bad_photo");
  assert.strictEqual(MR.setPhoto(base, "2026-12-22", "checkin", "short").error, "bad_photo");
  assert.strictEqual(MR.setPhoto(base, "2030-01-01", "month", "1AbC_dEf-123456").error, "not_found");
  assert.strictEqual(MR.setPhoto(p.readings, "2026-12-22", "checkin", "").readings[0].photo, "");        // ลบรูป
  const fixed = MR.addReading(p.readings, { type: "checkin", date: "2026-12-22", value: 5580 });        // แก้เลข = เก็บรูปเดิม
  assert.ok(fixed.ok); assert.strictEqual(fixed.readings[0].photo, "1AbC_dEf-123456"); assert.strictEqual(fixed.readings[0].value, 5580);
  assert.strictEqual(MR.normalizeReadings([{ type: "month", date: "2026-12-31", value: 1, photo: "<script>" }])[0].photo, ""); // รหัสรูปแปลก ๆ ถูกตัดทิ้ง
}

console.log("meter-readings tests passed");
