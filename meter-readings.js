"use strict";
// ─── ค่าไฟรายเดือน (ผู้เช่ารายเดือนของ The Loft) ───────────────────────────
// โมดูลล้วน ๆ (ไม่แตะ Redis/LINE/ชีท) — bot.js อ่านข้อมูลแล้วส่งเข้ามา
//
// กติกา (house rules): ค่าไฟหน่วยละ ฿10 ตามมิเตอร์จริง จดเลขตอน "เช็คอิน" · "สิ้นเดือน" · "เช็คเอาท์"
// แล้วเรียกเก็บผ่าน Airbnb Resolution Center (ระบบนี้ไม่ลงบิลรายแขกใน Apartmentery — เก็บเลขและคำนวณยอดเท่านั้น)
// ใช้กับ booking กลุ่มเดียวกับรอบทำความสะอาดรายสัปดาห์ (เช็คอิน >= WEEKLY_CLEANING_FROM_CHECKIN และพัก >= 30 คืน)

const TYPES = ["checkin", "month", "checkout"];
const RATE_DEFAULT = 10;

const rate = (env) => { const n = parseFloat((env || process.env).ELECTRIC_RATE_PER_UNIT); return Number.isFinite(n) && n > 0 ? n : RATE_DEFAULT; };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const PHOTO_ID = /^[A-Za-z0-9_-]{10,100}$/;   // Google Drive fileId ของรูปถ่ายมิเตอร์
const toMs = (iso) => Date.parse(iso + "T00:00:00Z");
const addDays = (iso, n) => new Date(toMs(iso) + n * 86400000).toISOString().slice(0, 10);
const lastDayOfMonth = (iso) => { const d = new Date(toMs(iso)); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };
const round2 = (n) => Math.round(n * 100) / 100;

// แถวที่ผู้ใช้ส่งมา → เรียงตามวันที่ (วันเดียวกัน: checkin < month < checkout)
function normalizeReadings(list) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && TYPES.includes(r.type) && ISO.test(r.date) && Number.isInteger(r.value) && r.value >= 0)
    .map((r) => ({ type: r.type, date: r.date, value: r.value, billed: !!r.billed, photo: PHOTO_ID.test(String(r.photo || "")) ? String(r.photo) : "" }))
    .sort((a, b) => a.date.localeCompare(b.date) || TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
}

// ช่วงที่คิดเงิน = ระหว่างเลขที่อ่านติดกัน 2 ครั้ง (ยอดตกที่ช่วงที่ "สิ้นสุด" ด้วยเลขหลัง)
function segments(readings, ratePerUnit) {
  const rs = normalizeReadings(readings), out = [];
  for (let i = 1; i < rs.length; i++) {
    const a = rs[i - 1], b = rs[i], units = b.value - a.value;
    out.push({ from: a.date, to: b.date, fromValue: a.value, toValue: b.value, units, amount: round2(units * ratePerUnit), billed: b.billed, endType: b.type, ok: units >= 0 });
  }
  return out;
}

// เพิ่ม/แก้เลขของวัน+ประเภทเดียวกัน (แทนที่) · เลขต้องไม่ต่ำกว่าเลขก่อนหน้า และไม่สูงกว่าเลขถัดไป
function addReading(list, rec) {
  if (!rec || !TYPES.includes(rec.type)) return { ok: false, error: "bad_type" };
  if (!ISO.test(String(rec.date || ""))) return { ok: false, error: "bad_date" };
  if (!Number.isInteger(rec.value) || rec.value < 0 || rec.value > 9999999) return { ok: false, error: "bad_value" };
  const all = normalizeReadings(list);
  const old = all.find((r) => r.date === rec.date && r.type === rec.type);
  const rest = all.filter((r) => r !== old);
  const next = normalizeReadings(rest.concat([{ type: rec.type, date: rec.date, value: rec.value, billed: false, photo: old ? old.photo : "" }]));
  for (let i = 1; i < next.length; i++) if (next[i].value < next[i - 1].value) return { ok: false, error: "lower_than_previous", at: next[i].date };
  return { ok: true, readings: next };
}
function removeReading(list, date, type) {
  return normalizeReadings(list).filter((r) => !(r.date === date && r.type === type));
}
function setBilled(list, date, type, billed) {
  let hit = false;
  const out = normalizeReadings(list).map((r) => { if (r.date === date && r.type === type) { hit = true; return { ...r, billed: !!billed }; } return r; });
  return hit ? { ok: true, readings: out } : { ok: false, error: "not_found" };
}

// แนบ/เปลี่ยน/ลบรูปถ่ายมิเตอร์ของเลขนั้น (photo ว่าง = ลบรูป)
function setPhoto(list, date, type, photo) {
  const id = String(photo || "");
  if (id && !PHOTO_ID.test(id)) return { ok: false, error: "bad_photo" };
  let hit = false;
  const out = normalizeReadings(list).map((r) => { if (r.date === date && r.type === type) { hit = true; return { ...r, photo: id }; } return r; });
  return hit ? { ok: true, readings: out } : { ok: false, error: "not_found" };
}

// ข้อความไว้คัดลอกไปส่งคำขอใน Resolution Center (ภาษาอังกฤษ เห็นโดยแขก)
function requestText(room, seg, ratePerUnit) {
  return "Electricity, room " + room + ", " + seg.from + " to " + seg.to + ": meter " + seg.fromValue + " → " + seg.toValue +
    " = " + seg.units + " units × THB" + ratePerUnit + " = THB" + seg.amount.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

// งานจดมิเตอร์ของ "วันนี้/พรุ่งนี้" (date) ต่อ stay ที่เข้าเกณฑ์: เช็คอิน / เช็คเอาท์ / สิ้นเดือน
// stays = [{room, guest, checkIn, checkOut, ...}] (ผ่านการกรองเข้าเกณฑ์แล้ว) · readingsByKey = { "room|checkIn": [...] }
function tasksForDate(stays, date, readingsByKey) {
  const out = [];
  for (const s of stays) {
    const have = normalizeReadings((readingsByKey || {})[s.room + "|" + s.checkIn]);
    const has = (type) => have.some((r) => r.type === type && r.date === date);
    if (date === s.checkIn) out.push({ room: s.room, guest: s.guest, type: "checkin", done: has("checkin") });
    else if (date === s.checkOut) out.push({ room: s.room, guest: s.guest, type: "checkout", done: has("checkout") });
    else if (date > s.checkIn && date < s.checkOut && date === lastDayOfMonth(date)) out.push({ room: s.room, guest: s.guest, type: "month", done: has("month") });
  }
  return out.sort((a, b) => a.room.localeCompare(b.room));
}

module.exports = { TYPES, rate, normalizeReadings, segments, addReading, removeReading, setBilled, setPhoto, requestText, tasksForDate, lastDayOfMonth, addDays };
