const assert = require("assert");
const { parseAirbnbStayDates } = require("../airbnb-dates.js");
const NOW = new Date("2026-12-20T00:30:00+07:00");

// อีเมลจริง 2026-12-19 (HMQ8Y48JY8): มีปี, และ "arrives Feb 3" อยู่ก่อนบล็อกวันที่
const real = "NEW BOOKING CONFIRMED! EDUARDO ARRIVES FEB 3.\n\nCheck-in Checkout\n\nWed, Feb 3, 2027 Sat, Apr 3, 2027\n\n1:00 PM 10:00 AM\n\nGUESTS\n\n1 adult";
assert.deepStrictEqual(parseAirbnbStayDates(real, NOW), { checkIn: "2027-02-03", checkOut: "2027-04-03" });

// HTML ที่ strip แล้ว
const html = "New booking confirmed! Eduardo arrives Feb 3. Check-in Wed, Feb 3, 2027 1:00 PM Checkout Sat, Apr 3, 2027 10:00 AM Guests 1 adult";
assert.deepStrictEqual(parseAirbnbStayDates(html, NOW), { checkIn: "2027-02-03", checkOut: "2027-04-03" });

// รูปแบบเก่า ไม่มีปี: เลือกปีจากวันในสัปดาห์ + ต้องเป็นอนาคต
const old = "Check-in Checkout\n\nSun, Oct 11 Tue, Oct 13\n\nGUESTS";
assert.deepStrictEqual(parseAirbnbStayDates(old, new Date("2026-09-20")), { checkIn: "2026-10-11", checkOut: "2026-10-13" });

// ไม่มีปี ข้ามปี: จองเดือน ธ.ค. เข้าพัก ม.ค. ปีถัดไป (Tue, Jan 12 → 2027)
assert.deepStrictEqual(
  parseAirbnbStayDates("Check-in Checkout Tue, Jan 12 Fri, Jan 15", NOW),
  { checkIn: "2027-01-12", checkOut: "2027-01-15" });

// ไม่มีปี check-out ข้ามปี (Tue, Dec 29 → Sat, Jan 2)
assert.deepStrictEqual(
  parseAirbnbStayDates("Check-in Checkout Tue, Dec 29 Sat, Jan 2", NOW),
  { checkIn: "2026-12-29", checkOut: "2027-01-02" });

// check-out ต้องหลัง check-in, ไม่งั้น null (ไม่เดา)
assert.strictEqual(parseAirbnbStayDates("Check-in Checkout Wed, Feb 3, 2027 Wed, Feb 3, 2027", NOW), null);
assert.strictEqual(parseAirbnbStayDates("Check-in Checkout Sat, Apr 3, 2027 Wed, Feb 3, 2027", NOW), null);
// มีวันเดียว / ไม่มีป้าย → null
assert.strictEqual(parseAirbnbStayDates("Check-in Wed, Feb 3, 2027", NOW), null);
assert.strictEqual(parseAirbnbStayDates("arrives Feb 3 Wed, Feb 3, 2027 Sat, Apr 3, 2027", NOW), null);
assert.strictEqual(parseAirbnbStayDates("", NOW), null);

console.log("airbnb-dates tests passed");
