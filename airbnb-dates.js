/**
 * airbnb-dates.js — อ่านวันเช็คอิน/เช็คเอาท์จากอีเมล "Reservation confirmed" ของ Airbnb
 *
 * บั๊กเดิม (2026-12-20, ห้อง 363 / HMQ8Y48JY8): Airbnb เปลี่ยนรูปแบบเป็น "Wed, Feb 3, 2027"
 * (มีปีต่อท้าย) regex เดิมจับไม่ได้ จึงตกไป fallback ที่หยิบ "Mon DD" สองตัวแรกในอีเมล
 * ซึ่งตัวแรกมาจากหัวข้อ "arrives Feb 3" → check-in = check-out และปีถูกแทนด้วยปีปัจจุบัน
 *
 * โมดูลนี้: อ่านเฉพาะวันที่ที่มีวันในสัปดาห์นำหน้า หลังป้าย "Check-in"; ถ้าไม่มีปีจะเลือกปีจาก
 * วันในสัปดาห์ (ต้องตรงปฏิทิน) และต้องไม่อยู่ในอดีต; check-out ต้องหลัง check-in เสมอ
 */
const MONTHS = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
const DOW    = { sun:0, mon:1, tue:2, wed:3, thu:4, fri:5, sat:6 };
const DATE_RE = /\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat),?\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(20\d{2}))?/gi;
const DAY_MS = 86400000;

const iso = (y, m, d) => y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
const utc = (y, m, d) => Date.UTC(y, m, d);
const weekdayOf = (y, m, d) => new Date(utc(y, m, d)).getUTCDay();
const validDate = (y, m, d) => { const t = new Date(utc(y, m, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d; };

/** หาปีที่ทำให้วันที่ (ไม่มีปี) ตรงกับวันในสัปดาห์ และ >= minMs; ไม่เจอ → null */
function pickYear(tok, minMs, fromYear) {
  for (let y = fromYear; y <= fromYear + 8; y++) {
    if (!validDate(y, tok.m, tok.d)) continue;
    if (weekdayOf(y, tok.m, tok.d) !== tok.dow) continue;
    if (utc(y, tok.m, tok.d) >= minMs) return y;
  }
  return null;
}

function tokens(text) {
  const out = [];
  let m;
  DATE_RE.lastIndex = 0;
  while ((m = DATE_RE.exec(text)) !== null) {
    out.push({ dow: DOW[m[1].toLowerCase()], m: MONTHS[m[2].toLowerCase()], d: parseInt(m[3], 10), y: m[4] ? parseInt(m[4], 10) : null });
  }
  return out;
}

/**
 * @param {string} text  ข้อความอีเมล (plain หรือ HTML ที่ strip แล้ว)
 * @param {Date}   now   เวลาปัจจุบัน (ใส่เพื่อเทส)
 * @returns {{checkIn:string, checkOut:string}|null}
 */
function parseAirbnbStayDates(text, now = new Date()) {
  if (!text) return null;
  const label = text.search(/Check-?in/i);
  if (label < 0) return null;
  const toks = tokens(text.slice(label));
  if (toks.length < 2) return null;
  const [a, b] = toks;

  // ยอมให้ check-in ย้อนหลังได้ไม่เกิน 30 วัน (กรณีจองเข้ามาวันเดียวกัน/ซิงก์ช้า)
  const floor = utc(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 30 * DAY_MS;
  const yIn = a.y != null ? a.y : pickYear(a, floor, now.getUTCFullYear() - 1);
  if (yIn == null || !validDate(yIn, a.m, a.d)) return null;
  const inMs = utc(yIn, a.m, a.d);

  const yOut = b.y != null ? b.y : pickYear(b, inMs + DAY_MS, yIn);
  if (yOut == null || !validDate(yOut, b.m, b.d)) return null;
  const outMs = utc(yOut, b.m, b.d);
  if (outMs <= inMs) return null;

  return { checkIn: iso(yIn, a.m, a.d), checkOut: iso(yOut, b.m, b.d) };
}

module.exports = { parseAirbnbStayDates };
