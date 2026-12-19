"use strict";
// ─── ทำความสะอาดประจำสัปดาห์ (ผู้เช่ารายเดือน) ─────────────────────────────
// โมดูลล้วน ๆ (ไม่แตะ Redis/LINE/ชีท) — bot.js เป็นคนอ่านข้อมูลแล้วส่งเข้ามา
//
// กติกา (ตกลงกับเจ้าของ 2026-12-19):
//  • แต่ละประเภทห้องมีวันประจำ (จ.–ศ.) ช่วงบ่าย 13:00–17:00 วันละไม่เกิน 2 ห้อง เช้าเว้นไว้ให้ห้องเช็คเอาท์
//  • ใช้เฉพาะ booking ที่เช็คอินตั้งแต่ WEEKLY_CLEANING_FROM_CHECKIN เป็นต้นไป และพักตั้งแต่ 30 คืนขึ้นไป
//    (booking เดิมใช้ house rules เดิม — ไม่เข้ารอบนี้)
//  • ข้ามรอบเมื่อ: วันนั้นเป็นวันเช็คอิน/เช็คเอาท์ของห้อง, เช็คอินมาไม่ถึง 5 วัน,
//    เหลือน้อยกว่า 3 วันก่อนเช็คเอาท์, ผู้เข้าพักแจ้งข้าม
//  • เกินเพดาน 2 ห้อง/วัน → ส่วนเกินไปวันเสาร์ (วันชดเชย)  อาทิตย์หยุด

const DEFAULT_SCHEDULE = [
  { type: "Elegance", rooms: ["103", "204"], dow: 1 },   // จันทร์
  { type: "Allure",   rooms: ["203", "205"], dow: 2 },   // อังคาร
  { type: "Legacy",   rooms: ["113", "214"], dow: 3 },   // พุธ
  { type: "Radiance", rooms: ["209", "210"], dow: 4 },   // พฤหัสบดี
  { type: "Luxury",   rooms: ["300"],        dow: 5 },   // ศุกร์
  { type: "Retro",    rooms: ["108"],        dow: 5 },   // ศุกร์
];
const MAKEUP_DOW = 6; // เสาร์

function getConfig(env) {
  env = env || process.env;
  const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
  return {
    enabled: String(env.WEEKLY_CLEANING_ENABLED || "").toLowerCase() === "true",
    fromCheckIn: /^\d{4}-\d{2}-\d{2}$/.test(env.WEEKLY_CLEANING_FROM_CHECKIN || "") ? env.WEEKLY_CLEANING_FROM_CHECKIN : "2026-12-19",
    minNights: int(env.WEEKLY_CLEANING_MIN_NIGHTS, 30),
    maxPerDay: int(env.WEEKLY_CLEANING_MAX_PER_DAY, 2),
    minDaysAfterCheckIn: 5,     // รอบแรกไม่ก่อน 5 วันหลังเช็คอิน (ห้องเพิ่งทำความสะอาดก่อนเข้าพัก)
    minDaysBeforeCheckOut: 3,   // เหลือน้อยกว่า 3 วันก่อนเช็คเอาท์ → ข้าม
    schedule: DEFAULT_SCHEDULE,
    window: "13:00–17:00",
  };
}

// ── วันที่ (YYYY-MM-DD ล้วน ๆ ใช้ UTC กันเขตเวลา) ──
const DAY = 86400000;
const toMs = (iso) => Date.parse(iso + "T00:00:00Z");
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => fromMs(toMs(iso) + n * DAY);
const diffDays = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);   // b - a
const dowOf = (iso) => new Date(toMs(iso)).getUTCDay();             // 0=อา … 6=ส

const roomNum = (r) => { const m = String(r == null ? "" : r).match(/\b(\d{3})\b/); return m ? m[1] : String(r || "").trim(); };

function scheduleFor(room, cfg) {
  const n = roomNum(room);
  const s = cfg.schedule.find((x) => x.rooms.includes(n));
  return s ? { type: s.type, dow: s.dow } : null;
}
const roomsOnDow = (dow, cfg) =>
  cfg.schedule.filter((s) => s.dow === dow).flatMap((s) => s.rooms.map((room) => ({ room, type: s.type })));

// แขกเดิมต่อพักห้องเดิมแบบจองใหม่ติดกัน (checkOut ใบเก่า = checkIn ใบใหม่) นับเป็นการพักต่อเนื่องก้อนเดียว
function mergeContinuations(stays) {
  const sorted = stays.map((s) => ({ ...s, room: roomNum(s.room) }))
    .sort((a, b) => (a.room === b.room ? a.checkIn.localeCompare(b.checkIn) : a.room.localeCompare(b.room)));
  const out = [];
  for (const s of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.room === s.room && prev.guest === s.guest && prev.checkOut === s.checkIn) {
      prev.checkOut = s.checkOut;
      prev.note = s.note || prev.note;
      prev.guests = s.guests || prev.guests;
    } else out.push({ ...s });
  }
  return out;
}

function eligibleStays(stays, cfg) {
  return mergeContinuations(stays).filter((s) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s.checkIn) && /^\d{4}-\d{2}-\d{2}$/.test(s.checkOut) &&
    s.checkIn >= cfg.fromCheckIn && diffDays(s.checkIn, s.checkOut) >= cfg.minNights);
}

// ประเมินห้องหนึ่งในวันหนึ่ง → null = ทำได้ / สตริง = เหตุผลที่ข้าม
function skipReason(stay, date, cfg, skipRooms) {
  if (date === stay.checkOut) return "checkout_day";
  if (date === stay.checkIn) return "checkin_day";
  if (date < stay.checkIn || date > stay.checkOut) return "not_staying";
  if (diffDays(stay.checkIn, date) < cfg.minDaysAfterCheckIn) return "too_early";
  if (diffDays(date, stay.checkOut) < cfg.minDaysBeforeCheckOut) return "near_checkout";
  if (skipRooms && skipRooms.has(stay.room)) return "guest_skip";
  return null;
}

// แผนของวันหนึ่ง (weekday = ห้องประจำวันนั้น, เสาร์ = ส่วนเกินของ จ.–ศ. สัปดาห์เดียวกัน)
// ctx = { stays (ดิบ), cfg, skipsByDate: { "YYYY-MM-DD": [ห้อง] }, linenByDate: { ... } }
function planDay(date, ctx) {
  const cfg = ctx.cfg, stays = eligibleStays(ctx.stays, cfg);
  const skipsOf = (d) => new Set(((ctx.skipsByDate || {})[d] || []).map(roomNum));
  const linenOf = (d) => new Set(((ctx.linenByDate || {})[d] || []).map(roomNum));
  const dow = dowOf(date);
  const res = { date, dow, cleans: [], skipped: [], overflow: [] };
  if (dow === 0) return res;

  const evalDay = (d, candidates, skipRooms) => {
    const ok = [], skipped = [];
    for (const c of candidates) {
      const stay = stays.find((s) => s.room === c.room && s.checkIn <= d && d <= s.checkOut);
      if (!stay) continue; // ห้องว่าง หรือเป็น booking เดิม (ไม่เข้าเกณฑ์) → ไม่เกี่ยวกับรอบนี้
      const why = skipReason(stay, d, cfg, skipRooms);
      const item = { room: c.room, type: c.type, guest: stay.guest, guests: stay.guests, note: stay.note, checkIn: stay.checkIn, checkOut: stay.checkOut };
      if (why) skipped.push({ ...item, reason: why }); else ok.push(item);
    }
    ok.sort((a, b) => a.room.localeCompare(b.room));
    return { ok, skipped };
  };
  const cap = (list, d) => {
    const keep = list.slice(0, cfg.maxPerDay), over = list.slice(cfg.maxPerDay);
    return { keep, over };
  };

  if (dow !== MAKEUP_DOW) {
    const { ok, skipped } = evalDay(date, roomsOnDow(dow, cfg), skipsOf(date));
    const { keep, over } = cap(ok, date);
    res.cleans = keep;
    res.skipped = skipped.concat(over.map((o) => ({ ...o, reason: "overflow" })));
    res.overflow = over;
  } else {
    // เสาร์: รวมห้องเกินเพดานของ จ.–ศ. ที่ผ่านมา แล้วประเมินใหม่ตามวันเสาร์
    const cands = [];
    for (let i = 5; i >= 1; i--) {
      const d = addDays(date, -i);
      const { ok } = evalDay(d, roomsOnDow(dowOf(d), cfg), skipsOf(d));
      cap(ok, d).over.forEach((o) => cands.push({ room: o.room, type: o.type }));
    }
    const { ok, skipped } = evalDay(date, cands, skipsOf(date));
    const { keep, over } = cap(ok, date);
    res.cleans = keep;
    res.skipped = skipped.filter((s) => s.reason === "guest_skip").concat(over.map((o) => ({ ...o, reason: "overflow" })));
    res.overflow = over;
  }
  const linen = linenOf(date);
  res.cleans = res.cleans.map((c) => ({ ...c, linen: linen.has(c.room) }));
  return res;
}

// ── คำสั่งแอดมิน: /skip 204 · /linen 204 · /extra 204 (ทำความสะอาดพิเศษตามคำขอ) [วันที่|off] ──
// ค่าเริ่มต้นของวันที่ = พรุ่งนี้ (defaultDate) · "off" = ยกเลิกคำสั่งนั้น
function parseWeeklyCommand(text, defaultDate) {
  const m = String(text || "").trim().toLowerCase()
    .match(/^\/(skip|ข้าม|linen|ผ้า|extra|พิเศษ)\s+(?:ห้อง\s*)?(\d{3})(?:\s+(\d{4}-\d{2}-\d{2}))?(?:\s+(off|ยกเลิก))?$/);
  if (!m) return null;
  const kind = (m[1] === "skip" || m[1] === "ข้าม") ? "skip" : (m[1] === "extra" || m[1] === "พิเศษ") ? "extra" : "linen";
  return { kind, room: m[2], date: m[3] || defaultDate, off: !!m[4] };
}

function allRooms(cfg) {
  return cfg.schedule.flatMap((x) => x.rooms.map((room) => ({ room, type: x.type }))).sort((a, b) => a.room.localeCompare(b.room));
}

module.exports = {
  allRooms,
  DEFAULT_SCHEDULE, MAKEUP_DOW, getConfig, roomNum, scheduleFor, roomsOnDow,
  mergeContinuations, eligibleStays, skipReason, planDay, parseWeeklyCommand,
  addDays, diffDays, dowOf,
};
