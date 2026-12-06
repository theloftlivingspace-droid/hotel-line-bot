const assert = require("assert");
const { extractStayDateStrings, sameDay } = require("../airbnb-dates.js");

// ── เคสจริง: Adel Amarni, Mycondo 363, 30 คืนข้ามปี (อีเมล 2026-12-05) ──
// Airbnb ใส่ปีกำกับเมื่อข้ามปี; บั๊กเดิมได้ checkOut = checkIn = Dec 9
const adelText =
  "NEW BOOKING CONFIRMED! ADEL ARRIVES DEC 9.\n" +
  "https://www.airbnb.com/rooms/18163498?src=1\n" +
  "Check-in Checkout\n\nWed, Dec 9, 2026 Fri, Jan 8, 2027\n\n1:00 PM 10:00 AM\n\nCONFIRMATION CODE\nHMEMD4YDE4\n";
const adelHtmlBody = "NEW BOOKING CONFIRMED! ADEL ARRIVES DEC 9. Check-in Checkout Wed, Dec 9, 2026 Fri, Jan 8, 2027 1:00 PM 10:00 AM";
const adelSubject = "Reservation confirmed - Adel Amarni arrives Dec 9";

let r = extractStayDateStrings({ combined: adelSubject + "\n" + adelText, subject: adelSubject, htmlBody: adelHtmlBody });
assert.deepStrictEqual(r, { checkIn: "Dec 9, 2026", checkOut: "Jan 8, 2027" });

// เซลล์ HTML มีปีกำกับ ( >Wed, Dec 9, 2026< )
r = extractStayDateStrings({
  rawHtml: '<td class="heading2">Wed, Dec 9, 2026</td><td class="heading2">Fri, Jan 8, 2027</td>',
  combined: "", subject: adelSubject, htmlBody: "",
});
assert.deepStrictEqual(r, { checkIn: "Dec 9, 2026", checkOut: "Jan 8, 2027" });

// ไม่มี anchor "Check-in Checkout" และไม่มี html cell → fallback หลวมต้องไม่เอาวันซ้ำ (บั๊กเดิม)
r = extractStayDateStrings({
  combined: "", subject: adelSubject,
  htmlBody: "ARRIVES DEC 9. something Wed, Dec 9, 2026 and then Fri, Jan 8, 2027",
});
assert.strictEqual(r.checkIn, "Dec 9");
assert.notStrictEqual(r.checkOut, "Dec 9");
assert.ok(!sameDay(r.checkIn, r.checkOut));
assert.strictEqual(r.checkOut, "Jan 8, 2027");

// ── รูปแบบเดิมที่ไม่มีปี ต้องยังทำงาน ──
const oldText = "Check-in Checkout\n\nSat, Jun 20 Sun, Jul 12\n";
r = extractStayDateStrings({ combined: "Reservation confirmed - X arrives Jun 20\n" + oldText, subject: "Reservation confirmed - X arrives Jun 20", htmlBody: "" });
assert.deepStrictEqual(r, { checkIn: "Jun 20", checkOut: "Jul 12" });
r = extractStayDateStrings({ rawHtml: '<td>Sat, Jun 20</td><td>Sun, Jul 12</td>', combined: "", subject: "", htmlBody: "" });
assert.deepStrictEqual(r, { checkIn: "Jun 20", checkOut: "Jul 12" });

// ── หาไม่เจอ/มีแต่วันเดียว → null (ไม่เดาเป็น 0 คืน) ──
assert.strictEqual(extractStayDateStrings({ combined: "no dates here", subject: "", htmlBody: "" }), null);
assert.strictEqual(extractStayDateStrings({ combined: "", subject: "arrives Dec 9", htmlBody: "ARRIVES DEC 9 only" }), null);

// sameDay
assert.ok(sameDay("Dec 9", "Dec 9, 2026"));
assert.ok(!sameDay("Dec 9, 2026", "Dec 9, 2027"));
assert.ok(!sameDay("Dec 9", "Jan 8, 2027"));
console.log("airbnb-dates tests passed");
