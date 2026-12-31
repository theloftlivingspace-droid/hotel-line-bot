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
assert.strictEqual(MR.requestText("205", segs[0], 10), "Electricity charge, room 205\nPeriod: from 22 Dec 2026 (check-in) to 31 Dec 2026 (month end)\nMeter: 5578 → 5710 = 132 units\nAmount: 132 units × THB10 = THB1,320\nPlease pay through the Airbnb Resolution Center: https://www.airbnb.com/resolutions");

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

// ── รูปมิเตอร์ ──
let p = MR.addReading([], { type: "checkin", date: "2026-12-22", value: 5578 }).readings;
p = MR.setPhoto(p, "2026-12-22", "checkin").readings;
assert.strictEqual(p[0].photo, true);
assert.strictEqual(MR.addReading(p, { type: "checkin", date: "2026-12-22", value: 5579 }).readings[0].photo, true); // แก้เลขแล้วรูปยังอยู่
assert.strictEqual(MR.setBilled(p, "2026-12-22", "checkin", true).readings[0].photo, true);
assert.strictEqual(MR.setPhoto(p, "2026-12-23", "checkin").ok, false);
assert.strictEqual(MR.validPhoto("/9j/4AAQSkZJRg=="), true);
assert.strictEqual(MR.validPhoto("iVBORw0KGgo="), false);
assert.strictEqual(MR.validPhoto("/9j/" + "A".repeat(900000)), false);

// ── ดึงเลขสิ้นเดือนจาก Apartmentery ──
{
  const st = { checkIn: "2026-12-22", checkOut: "2027-03-10" };
  assert.deepStrictEqual(MR.monthEnds(st.checkIn, st.checkOut), ["2026-12-31", "2027-01-31", "2027-02-28"]);
  assert.deepStrictEqual(MR.monthEnds("2026-12-31", "2027-02-05"), ["2027-01-31"]);      // เช็คอินวันสิ้นเดือน ไม่นับเป็นสิ้นเดือน
  assert.deepStrictEqual(MR.monthEnds("2026-12-22", "2026-12-31"), []);                   // เช็คเอาท์วันสิ้นเดือน = เลขเช็คเอาท์ ไม่ใช่สิ้นเดือน
  const apt = [
    { date: "2026-12-01", time: "11:27:21", value: 5578 },   // ก่อนเช็คอิน
    { date: "2027-01-01", time: "11:02:10", value: 5720 },   // เดือน ธ.ค. จดวันที่ 1
    { date: "2027-01-31", time: "16:30:00", value: 5900 },   // เดือน ม.ค. จดวันสุดท้าย
  ];
  const base = MR.addReading([], { type: "checkin", date: "2026-12-22", value: 5600 }).readings;
  const p = MR.planImport(st, apt, base, { today: "2027-02-02" });
  assert.deepStrictEqual(p.adds.map((a) => [a.monthEnd, a.date, a.value]), [["2026-12-31", "2027-01-01", 5720], ["2027-01-31", "2027-01-31", 5900]]);
  assert.strictEqual(p.readings.filter((r) => r.src === "apartmentery").length, 2);
  assert.strictEqual(p.skips[0].reason, "no_reading"); assert.strictEqual(p.skips[0].monthEnd, "2027-02-28");
  assert.strictEqual(p.skips[0].windowClosed, false);                                       // ยังไม่ถึงปลายหน้าต่างของ ก.พ.
  assert.strictEqual(MR.planImport(st, apt, base, { today: "2027-03-05" }).skips.find((s) => s.monthEnd === "2027-02-28").windowClosed, true);
  // ซ้ำได้ปลอดภัย: รันอีกรอบไม่เพิ่ม
  const again = MR.planImport(st, apt, p.readings, { today: "2027-02-02" });
  assert.strictEqual(again.adds.length, 0); assert.ok(again.skips.filter((s) => s.reason === "already").length === 2);
  // แม่บ้านจดเองไว้แล้ว (วันที่ 31 ธ.ค.) → ไม่ทับ ไม่เพิ่มเลขวันที่ 1
  const manual = MR.addReading(base, { type: "month", date: "2026-12-31", value: 5715 }).readings;
  const keep = MR.planImport(st, apt, manual, { today: "2027-02-02" });
  assert.strictEqual(keep.adds.map((a) => a.monthEnd).includes("2026-12-31"), false);
  assert.strictEqual(keep.skips.find((s) => s.monthEnd === "2026-12-31").reason, "already");
  // เลขต่ำกว่าเลขก่อนหน้า / ทศนิยม → ไม่บันทึก แต่รายงานเหตุผล
  const low = MR.planImport(st, [{ date: "2027-01-01", time: "10:00:00", value: 5000 }], base, {});
  assert.strictEqual(low.adds.length, 0); assert.strictEqual(low.skips[0].reason, "lower_than_previous");
  const dec = MR.planImport(st, [{ date: "2027-01-01", time: "10:00:00", value: 5720.5 }], base, {});
  assert.strictEqual(dec.skips[0].reason, "non_integer");
  // ช่วงวันที่: จดก่อนสิ้นเดือนเกิน 1 วัน หรือหลังเกิน 3 วัน ไม่ถูกนับ · ใช้เลขล่าสุดในช่วง
  assert.strictEqual(MR.planImport(st, [{ date: "2026-12-28", time: "09:00:00", value: 5650 }], base, {}).adds.length, 0);
  assert.strictEqual(MR.planImport(st, [{ date: "2027-01-05", time: "09:00:00", value: 5730 }], base, {}).adds.length, 0);
  const two = MR.planImport(st, [{ date: "2026-12-31", time: "09:00:00", value: 5710 }, { date: "2027-01-01", time: "11:00:00", value: 5722 }], base, {});
  assert.strictEqual(two.adds[0].value, 5722);
  // ข้อมูลขยะไม่ทำให้พัง
  assert.strictEqual(MR.planImport(st, [null, { date: "x", value: 1 }, { date: "2027-01-01", value: "abc" }], base, {}).adds.length, 0);
  // src ถูกเก็บ และการแก้เลขด้วยมือภายหลัง = ตัดป้าย apartmentery ออก
  const edited = MR.addReading(p.readings, { type: "month", date: "2027-01-01", value: 5721 });
  assert.ok(!edited.readings.find((r) => r.date === "2027-01-01").src);
}

console.log("meter-readings tests passed");
