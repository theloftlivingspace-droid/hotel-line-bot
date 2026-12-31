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
const toMs = (iso) => Date.parse(iso + "T00:00:00Z");
const addDays = (iso, n) => new Date(toMs(iso) + n * 86400000).toISOString().slice(0, 10);
const lastDayOfMonth = (iso) => { const d = new Date(toMs(iso)); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };
const round2 = (n) => Math.round(n * 100) / 100;
const diffDays = (a, b) => Math.round((toMs(b) - toMs(a)) / 86400000);   // b - a

// แถวที่ผู้ใช้ส่งมา → เรียงตามวันที่ (วันเดียวกัน: checkin < month < checkout)
function normalizeReadings(list) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && TYPES.includes(r.type) && ISO.test(r.date) && Number.isInteger(r.value) && r.value >= 0)
    .map((r) => ({ type: r.type, date: r.date, value: r.value, billed: !!r.billed, ...(r.photo ? { photo: true } : {}), ...(r.src === "apartmentery" ? { src: "apartmentery" } : {}) }))
    .sort((a, b) => a.date.localeCompare(b.date) || TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
}

// ช่วงที่คิดเงิน = ระหว่างเลขที่อ่านติดกัน 2 ครั้ง (ยอดตกที่ช่วงที่ "สิ้นสุด" ด้วยเลขหลัง)
function segments(readings, ratePerUnit) {
  const rs = normalizeReadings(readings), out = [];
  for (let i = 1; i < rs.length; i++) {
    const a = rs[i - 1], b = rs[i], units = b.value - a.value;
    out.push({ from: a.date, to: b.date, fromValue: a.value, toValue: b.value, units, amount: round2(units * ratePerUnit), billed: b.billed, fromType: a.type, endType: b.type, ok: units >= 0 });
  }
  return out;
}

// เพิ่ม/แก้เลขของวัน+ประเภทเดียวกัน (แทนที่) · เลขต้องไม่ต่ำกว่าเลขก่อนหน้า และไม่สูงกว่าเลขถัดไป
function addReading(list, rec) {
  if (!rec || !TYPES.includes(rec.type)) return { ok: false, error: "bad_type" };
  if (!ISO.test(String(rec.date || ""))) return { ok: false, error: "bad_date" };
  if (!Number.isInteger(rec.value) || rec.value < 0 || rec.value > 9999999) return { ok: false, error: "bad_value" };
  const rest = normalizeReadings(list).filter((r) => !(r.date === rec.date && r.type === rec.type));
  // แก้เลขของรายการเดิม → รูปมิเตอร์ที่แนบไว้ยังอยู่
  const hadPhoto = normalizeReadings(list).some((r) => r.date === rec.date && r.type === rec.type && r.photo);
  const next = normalizeReadings(rest.concat([{ type: rec.type, date: rec.date, value: rec.value, billed: false, photo: hadPhoto, src: rec.src }]));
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

function setPhoto(list, date, type) {
  let hit = false;
  const out = normalizeReadings(list).map((r) => { if (r.date === date && r.type === type) { hit = true; return { ...r, photo: true }; } return r; });
  return hit ? { ok: true, readings: out } : { ok: false, error: "not_found" };
}
// รูปมิเตอร์: รับเฉพาะ JPEG แบบ base64 (แดชบอร์ดย่อรูปก่อนส่ง) ขนาดไม่เกิน ~600KB เพราะเก็บใน Redis
const PHOTO_MAX_CHARS = 800000;
function validPhoto(b64) {
  return typeof b64 === "string" && b64.startsWith("/9j/") && b64.length <= PHOTO_MAX_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(b64);
}
const photoKey = (room, checkIn, type, date) => "meter_img:" + [room, checkIn, type, date].join(":");

// ข้อความไว้คัดลอกไปส่งคำขอใน Resolution Center (ภาษาอังกฤษ เห็นโดยแขก)
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LABEL = { checkin: "check-in", month: "month end", checkout: "check-out" };
const niceDate = (iso) => Number(iso.slice(8)) + " " + MONTHS[Number(iso.slice(5, 7)) - 1] + " " + iso.slice(0, 4);
const RESOLUTION_URL = "https://www.airbnb.com/resolutions";
function requestText(room, seg, ratePerUnit) {
  const at = (date, type) => niceDate(date) + (LABEL[type] ? " (" + LABEL[type] + ")" : "");
  return [
    "Electricity charge, room " + room,
    "Period: from " + at(seg.from, seg.fromType) + " to " + at(seg.to, seg.endType),
    "Meter: " + seg.fromValue + " → " + seg.toValue + " = " + seg.units + " units",
    "Amount: " + seg.units + " units × THB" + ratePerUnit + " = THB" + seg.amount.toLocaleString("en-US", { maximumFractionDigits: 2 }),
    "Please pay through the Airbnb Resolution Center: " + RESOLUTION_URL,
  ].join("\n");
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

// ── ดึงเลขสิ้นเดือนจาก Apartmentery (สาขา ณัฐนาฏ จดมิเตอร์ห้อง The Loft ไว้ให้อยู่แล้ว) ──
// วันที่จดใน Apartmentery ไม่ตายตัว (บางเดือนวันสุดท้าย บางเดือนวันที่ 1) → รับเลขที่จดช่วง [สิ้นเดือน-1 วัน, สิ้นเดือน+3 วัน]
const IMPORT_BEFORE = 1, IMPORT_AFTER = 3;
// วันสุดท้ายของเดือนที่อยู่ระหว่างการเข้าพัก (เช็คอิน < วันนั้น < เช็คเอาท์)
function monthEnds(checkIn, checkOut) {
  const out = [];
  let L = lastDayOfMonth(checkIn);
  while (L < checkOut) { if (L > checkIn) out.push(L); L = lastDayOfMonth(addDays(L, 1)); }
  return out;
}
// stay = {checkIn, checkOut} · aptRows = [{date:'YYYY-MM-DD', time, value}] ของห้องนั้นจาก Apartmentery · existing = เลขที่จดไว้แล้ว
// ผล: { adds, skips, readings } — เลขที่แม่บ้านจดเองมาก่อน (type month ภายใน ±3 วัน) ถูกเก็บไว้ ไม่ทับ
function planImport(stay, aptRows, existing, opts) {
  const today = (opts && opts.today) || "";
  const rows = (Array.isArray(aptRows) ? aptRows : [])
    .filter((r) => r && ISO.test(String(r.date || "")) && Number.isFinite(Number(r.value)))
    .map((r) => ({ date: r.date, time: String(r.time || ""), value: Number(r.value) }))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  let cur = normalizeReadings(existing);
  const adds = [], skips = [];
  for (const L of monthEnds(stay.checkIn, stay.checkOut)) {
    const lo = addDays(L, -IMPORT_BEFORE), hi = addDays(L, IMPORT_AFTER);
    const cands = rows.filter((r) => r.date >= lo && r.date <= hi && r.date > stay.checkIn && r.date <= stay.checkOut);
    const pick = cands[cands.length - 1];
    if (!pick) { skips.push({ monthEnd: L, reason: "no_reading", windowClosed: !!today && today > hi }); continue; }
    if (!Number.isInteger(pick.value)) { skips.push({ monthEnd: L, reason: "non_integer", date: pick.date, value: pick.value }); continue; }
    if (cur.some((r) => r.type === "month" && Math.abs(diffDays(r.date, pick.date)) <= 3)) { skips.push({ monthEnd: L, reason: "already" }); continue; }
    const r = addReading(cur, { type: "month", date: pick.date, value: pick.value, src: "apartmentery" });
    if (!r.ok) { skips.push({ monthEnd: L, reason: r.error, date: pick.date, value: pick.value }); continue; }
    cur = r.readings; adds.push({ monthEnd: L, date: pick.date, value: pick.value });
  }
  return { adds, skips, readings: cur };
}

module.exports = { TYPES, rate, normalizeReadings, segments, addReading, removeReading, setBilled, setPhoto, validPhoto, photoKey, requestText, tasksForDate, lastDayOfMonth, addDays, monthEnds, planImport };
