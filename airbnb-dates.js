// ดึงวันเช็คอิน/เช็คเอาท์จากอีเมล "Reservation confirmed" ของ Airbnb (ห้อง 363 Mycondo)
//
// บั๊กเดิม (Adel Amarni 2026-12-09 → 2027-01-08 กลายเป็น 0 คืน): เมื่อการจองข้ามปี Airbnb เขียนปีกำกับ
// ("Wed, Dec 9, 2026  Fri, Jan 8, 2027") ซึ่ง pattern เดิมที่คาด "Day, Mon DD" ไม่เจอ จึงตกไป fallback สุดท้าย
// ที่หยิบ "Mon DD" สองตัวแรกในหน้า = "ARRIVES DEC 9" กับวันเช็คอินเอง → checkOut = checkIn
//
// ไฟล์นี้คืนค่าเป็นสตริง (เช่น "Dec 9, 2026") ให้ isoDate() ใน email-sync.js แปลงต่อ — ไม่มีวันที่ซ้ำกัน
const DAY  = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const MON  = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const DATE = MON + "[a-z]*\\.? \\d{1,2}(?:,\\s*\\d{4})?";   // "Dec 9" หรือ "Dec 9, 2026"
const LEAD_DAY = new RegExp("^" + DAY + ",\\s+", "i");

const dm = (s) => (s || "").replace(/,?\s*\d{4}\s*$/, "").replace(/[.,]/g, "").trim().toLowerCase();
const yr = (s) => { const m = /(\d{4})\s*$/.exec(s || ""); return m ? m[1] : null; };
// วันเดียวกันไหม (ไม่สนว่ามีปีกำกับหรือไม่ ถ้ามีทั้งคู่ต้องปีตรงกัน)
function sameDay(a, b) {
  if (!a || !b) return false;
  if (dm(a) !== dm(b)) return false;
  const ya = yr(a), yb = yr(b);
  return !ya || !yb || ya === yb;
}
const strip = (s) => s.replace(LEAD_DAY, "").trim();

// เลือกคู่แรกที่ "ต่างวันกัน" จากลำดับวันที่
function firstDistinctPair(list) {
  if (!list.length) return null;
  const a = list[0];
  const b = list.find(d => !sameDay(a, d));
  return b ? { checkIn: a, checkOut: b } : null;
}

function extractStayDateStrings({ rawHtml = "", combined = "", subject = "", htmlBody = "" } = {}) {
  // 0) แม่นที่สุด: "Check-in Checkout  Wed, Dec 9, 2026  Fri, Jan 8, 2027" (มีหรือไม่มีปีก็ได้)
  let m = combined.match(new RegExp("Check-?in\\s+Check-?out\\s+" + DAY + ",\\s+(" + DATE + ")\\s+" + DAY + ",\\s+(" + DATE + ")", "i"));
  if (m && !sameDay(m[1], m[2])) return { checkIn: m[1], checkOut: m[2] };

  // 1) เซลล์ HTML: >Sat, Jun 20<  หรือ >Wed, Dec 9, 2026<
  const htmlDates = [];
  rawHtml.replace(new RegExp(">\\s*(" + DAY + ",\\s+" + DATE + ")\\s*<", "gi"), (_, d) => htmlDates.push(strip(d)));
  let pair = firstDistinctPair(htmlDates);
  if (pair) return pair;

  // 2) ข้อความ: "Sat, Jun 20  Sun, Jul 12" (ปีมีหรือไม่มีก็ได้)
  m = combined.match(new RegExp(DAY + ",\\s+(" + DATE + ")\\s+" + DAY + ",\\s+(" + DATE + ")", "i"));
  if (m && !sameDay(m[1], m[2])) return { checkIn: m[1], checkOut: m[2] };

  // 3) "will arrive on" / "check out on"
  const inFb  = combined.match(/will arrive on ([A-Za-z]+ \d{1,2},?\s*\d{0,4})/i);
  const outFb = combined.match(/check out on ([A-Za-z]+ \d{1,2},?\s*\d{0,4})/i);
  if (inFb && outFb && !sameDay(inFb[1], outFb[1])) return { checkIn: inFb[1].trim(), checkOut: outFb[1].trim() };

  // 4) fallback หลวม: "Mon DD" ทุกตัวในเนื้อหา — ต้อง "ต่างวันกัน" เท่านั้น (บั๊กเดิมหยิบวันซ้ำ)
  //    ถ้า subject บอกวัน arrives ให้ใช้เป็นเช็คอิน แล้วหาวันแรกที่ต่างออกไปเป็นเช็คเอาท์
  const loose = [];
  htmlBody.replace(new RegExp("\\b(" + MON + ")[a-z]*\\.?\\s+(\\d{1,2})(?:,\\s*(\\d{4}))?\\b", "gi"),
    (_, mo, d, y) => loose.push(mo + " " + d + (y ? ", " + y : "")));
  const subj = subject.match(/arrives\s+([A-Za-z]+ \d{1,2})/i);
  if (subj) {
    const co = loose.find(d => !sameDay(subj[1], d));
    return co ? { checkIn: subj[1], checkOut: co } : null;
  }
  return firstDistinctPair(loose);
}

module.exports = { extractStayDateStrings, sameDay };
