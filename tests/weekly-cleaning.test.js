const assert = require("assert");
const WC = require("../weekly-cleaning.js");

const cfg = WC.getConfig({ WEEKLY_CLEANING_ENABLED: "true" });
assert.strictEqual(cfg.enabled, true);
assert.strictEqual(cfg.fromCheckIn, "2026-12-19");
assert.strictEqual(cfg.minNights, 30);
assert.strictEqual(cfg.maxPerDay, 2);
assert.strictEqual(WC.getConfig({}).enabled, false); // ปิดเป็นค่าเริ่มต้น

// 2026-12-21 = จันทร์ (Elegance 103/204) · 12-22 อังคาร (Allure 203/205) · 12-26 เสาร์
assert.strictEqual(WC.dowOf("2026-12-21"), 1);
assert.strictEqual(WC.dowOf("2026-12-26"), 6);
assert.strictEqual(WC.dowOf("2026-12-27"), 0);

const stay = (room, guest, checkIn, checkOut, extra) => Object.assign({ room, guest, checkIn, checkOut, note: "", guests: null }, extra || {});
const plan = (stays, date, extra) => WC.planDay(date, Object.assign({ stays, cfg }, extra || {}));
const rooms = (p) => p.cleans.map((c) => c.room);

// ── ตารางตามประเภทห้อง ──
const monthly = [
  stay("204", "A", "2026-12-19", "2027-01-19"),
  stay("203", "B", "2026-12-19", "2027-01-19"),
  stay("300", "C", "2026-12-19", "2027-01-19"),
];
assert.deepStrictEqual(rooms(plan(monthly, "2026-12-28")), ["204"]);   // จันทร์ Elegance
assert.deepStrictEqual(rooms(plan(monthly, "2026-12-29")), ["203"]);   // อังคาร Allure
assert.deepStrictEqual(rooms(plan(monthly, "2026-12-30")), []);        // พุธ Legacy — ไม่มีห้องพัก
assert.deepStrictEqual(rooms(plan(monthly, "2027-01-01")), ["300"]);   // ศุกร์ Luxury
assert.deepStrictEqual(rooms(plan(monthly, "2026-12-27")), []);        // อาทิตย์หยุด

// ── booking เดิม (เช็คอินก่อนวันตัด) และพักสั้นกว่า 30 คืน ไม่เข้ารอบ ──
const old = [stay("204", "Old", "2026-12-10", "2027-01-20")];
assert.deepStrictEqual(rooms(plan(old, "2026-12-28")), []);
const shortStay = [stay("204", "Short", "2026-12-20", "2027-01-10")]; // 21 คืน
assert.deepStrictEqual(rooms(plan(shortStay, "2026-12-28")), []);
const exact30 = [stay("204", "Thirty", "2026-12-20", "2027-01-19")]; // 30 คืนพอดี
assert.deepStrictEqual(rooms(plan(exact30, "2026-12-28")), ["204"]);

// ── รอบแรกไม่ก่อน 5 วันหลังเช็คอิน ──
// เช็คอิน 12-21 (จ.) → จ.ถัดไป 12-28 = 7 วัน ✓ ; เช็คอิน 12-24 → 12-28 = 4 วัน ✗ ; เช็คอิน 12-23 → 5 วัน ✓
assert.deepStrictEqual(rooms(plan([stay("204", "A", "2026-12-24", "2027-01-30")], "2026-12-28")), []);
assert.deepStrictEqual(rooms(plan([stay("204", "A", "2026-12-23", "2027-01-30")], "2026-12-28")), ["204"]);
assert.strictEqual(plan([stay("204", "A", "2026-12-24", "2027-01-30")], "2026-12-28").skipped[0].reason, "too_early");

// ── วันเช็คอิน/เช็คเอาท์ของห้อง → ข้าม ──
const co = [stay("204", "A", "2026-12-19", "2027-01-18")]; // เช็คเอาท์ จันทร์ 2027-01-18
const pCo = plan(co, "2027-01-18");
assert.deepStrictEqual(rooms(pCo), []);
assert.strictEqual(pCo.skipped[0].reason, "checkout_day");
const ci = [stay("204", "A", "2026-12-28", "2027-02-01")];
assert.strictEqual(plan(ci, "2026-12-28").skipped[0].reason, "checkin_day");

// ── เหลือน้อยกว่า 3 วันก่อนเช็คเอาท์ → ข้าม ──
// เช็คเอาท์ พุธ 12-30 : จันทร์ 12-28 เหลือ 2 วัน ✗ ; เช็คเอาท์ ศุกร์ 01-01 : จันทร์ 12-28 เหลือ 4 วัน ✓
assert.deepStrictEqual(rooms(plan([stay("204", "A", "2026-11-30", "2026-12-30")], "2026-12-28")), []); // เช็คอินก่อนวันตัดอยู่แล้ว
assert.deepStrictEqual(rooms(plan([stay("204", "A", "2026-12-19", "2026-12-30")], "2026-12-28")), []); // 11 คืน → ไม่ถึง 30 คืน
const nearCfg = Object.assign({}, cfg, { minNights: 1 });
const pNear = WC.planDay("2026-12-28", { stays: [stay("204", "A", "2026-12-19", "2026-12-30")], cfg: nearCfg });
assert.strictEqual(pNear.cleans.length, 0);
assert.strictEqual(pNear.skipped[0].reason, "near_checkout");
const pFar = WC.planDay("2026-12-28", { stays: [stay("204", "A", "2026-12-19", "2027-01-01")], cfg: nearCfg });
assert.deepStrictEqual(pFar.cleans.map((c) => c.room), ["204"]);

// ── ผู้เข้าพักแจ้งข้าม / เปลี่ยนผ้า ──
const pSkip = plan(monthly, "2026-12-28", { skipsByDate: { "2026-12-28": ["204"] } });
assert.deepStrictEqual(rooms(pSkip), []);
assert.strictEqual(pSkip.skipped[0].reason, "guest_skip");
const pLinen = plan(monthly, "2026-12-28", { linenByDate: { "2026-12-28": ["204"] } });
assert.strictEqual(pLinen.cleans[0].linen, true);
assert.strictEqual(plan(monthly, "2026-12-28").cleans[0].linen, false);

// ── พักต่อเนื่อง (จองใหม่ติดกัน คนเดิมห้องเดิม) นับเป็นก้อนเดียว ──
const cont = [stay("204", "A", "2026-12-19", "2027-01-19"), stay("204", "A", "2027-01-19", "2027-02-19")];
assert.strictEqual(WC.mergeContinuations(cont).length, 1);
assert.deepStrictEqual(rooms(plan(cont, "2027-01-18")), ["204"]);  // จันทร์ — ไม่ใช่วันต่อสัญญา
assert.strictEqual(plan(cont, "2027-01-25").cleans.length, 1);      // จันทร์หลังต่อสัญญา (ไม่ถูกมองว่าเพิ่งเช็คอิน)
const swap = [stay("204", "A", "2026-12-19", "2027-01-19"), stay("204", "B", "2027-01-19", "2027-02-19")];
assert.strictEqual(WC.mergeContinuations(swap).length, 2);          // คนละแขก ไม่รวม

// ── เพดาน 2 ห้อง/วัน: ส่วนเกินไปวันเสาร์ ──
const three = [
  stay("103", "A", "2026-12-19", "2027-01-30"),
  stay("204", "B", "2026-12-19", "2027-01-30"),
  stay("205", "C", "2026-12-19", "2027-01-30"),
];
const cap3 = Object.assign({}, cfg, { schedule: [{ type: "Elegance", rooms: ["103", "204", "205"], dow: 1 }] });
const pMon = WC.planDay("2026-12-28", { stays: three, cfg: cap3 });
assert.deepStrictEqual(pMon.cleans.map((c) => c.room), ["103", "204"]);
assert.strictEqual(pMon.skipped.find((s) => s.room === "205").reason, "overflow");
const pSat = WC.planDay("2027-01-02", { stays: three, cfg: cap3 });  // เสาร์ของสัปดาห์ 12-28
assert.deepStrictEqual(pSat.cleans.map((c) => c.room), ["205"]);

// ── ห้องที่ไม่อยู่ในตาราง ไม่ทำให้พัง ──
assert.deepStrictEqual(rooms(plan([stay("999", "X", "2026-12-20", "2027-02-01")], "2026-12-28")), []);
assert.strictEqual(WC.scheduleFor("204 Allure", cfg).type, "Elegance"); // รับเลขห้องที่มีชื่อประเภทต่อท้าย

// ── คำสั่งแอดมิน ──
assert.deepStrictEqual(WC.parseWeeklyCommand("/skip 204", "2026-12-20"), { kind: "skip", room: "204", date: "2026-12-20", off: false });
assert.deepStrictEqual(WC.parseWeeklyCommand("/skip 204 2026-12-28", "2026-12-20"), { kind: "skip", room: "204", date: "2026-12-28", off: false });
assert.deepStrictEqual(WC.parseWeeklyCommand("/linen 205 off", "2026-12-20"), { kind: "linen", room: "205", date: "2026-12-20", off: true });
assert.strictEqual(WC.parseWeeklyCommand("/ข้าม ห้อง 204", "2026-12-20").kind, "skip");
assert.strictEqual(WC.parseWeeklyCommand("/backup", "2026-12-20"), null);
assert.strictEqual(WC.parseWeeklyCommand("204", "2026-12-20"), null);

assert.deepStrictEqual(WC.parseWeeklyCommand("/extra 204", "2026-12-20"), { kind: "extra", room: "204", date: "2026-12-20", off: false });
assert.deepStrictEqual(WC.parseWeeklyCommand("/พิเศษ 210 2026-12-30 off", "2026-12-20"), { kind: "extra", room: "210", date: "2026-12-30", off: true });
assert.strictEqual(WC.allRooms(cfg).length, 10);
assert.deepStrictEqual(WC.allRooms(cfg).map((r) => r.room).slice(0, 3), ["103", "108", "113"]);

console.log("weekly-cleaning tests passed");
