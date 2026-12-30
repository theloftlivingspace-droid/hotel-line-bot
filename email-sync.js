/**
 * Email Sync v6
 * - แจ้งจองใหม่ → ไลน์ส่วนตัวแอดมิน
 * - แอดมินยืนยันเลขห้อง → อัปเดต Sheet
 * - ถ้าเช็คอินวันนี้ + หลัง 19:00 → แจ้งกลุ่มแม่บ้านทันที
 * - ถ้าเช็คอินพรุ่งนี้/วันอื่น → รอ 19:00 ตามปกติ
 */

require("dotenv").config();
const Imap             = require("imap");
const { simpleParser } = require("mailparser");
const { google }       = require("googleapis");
const axios            = require("axios");
const cron             = require("node-cron");
const {
  buildGuestIndex, lookupGuests, isGuestOnlyEmail, guestsLine, planGuestFills, guestColIndexes, guestsFromRow,
  writeGuestsToRow, writeGuestsToRows,
} = require("./guests");
const { buildRoomNameIndex, fillRoomName } = require("./room-name");
const FC = require("./flex-cards"); // การ์ด navy/ทอง

const GMAIL_USER   = process.env.GMAIL_USER;
const GMAIL_PASS   = process.env.GMAIL_APP_PASSWORD;
const LINE_TOKEN   = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const LINE_GROUP   = process.env.LINE_GROUP_ID;
const ADMIN_ID     = process.env.ADMIN_USER_ID; // ไลน์ส่วนตัวแอดมิน
const SHEET_ID     = process.env.GOOGLE_SHEET_ID;
const SHEET_NAME   = process.env.GOOGLE_SHEET_NAME || "Sheet1";
const GAS_STYLE_URL = "https://script.google.com/macros/s/AKfycbxATx-qQyGBbDYhL--m7wid6PhNGecvDzAEt_9rVdix_xKZO1N3JePp7wOsbElDu0s/exec";

// ─────────────────────────────────────────────
// Room type map
// ─────────────────────────────────────────────
const ROOM_TYPE_MAP = {
  "103": "Elegance",
  "108": "Retro",
  "113": "Legacy",
  "203": "Allure",
  "204": "Elegance",
  "205": "Allure",
  "209": "Radiance",
  "210": "Radiance",
  "214": "Legacy",
  "300": "Luxury",
  "363": "Mycondo",  // Mycondo — Airbnb only, no maid group
};

// ห้องที่ไม่ต้องส่งกลุ่มแม่บ้าน
const NO_MAID_ROOMS = new Set(["363"]);

// ห้องที่ปิดชั่วคราว (เช่น ปิดปรับปรุง) — ระบบ auto-assign จะไม่เลือกห้องนี้
// ถ้า booking มีวันเข้าพัก/ออก คาบเกี่ยวกับช่วงที่ปิดไว้
const BLOCKED_ROOMS = [
  { room: "103", from: "2026-07-31", to: "2026-08-30" }, // ปิดปรับปรุง 1 เดือน
];
function isRoomBlocked(room, checkIn, checkOut) {
  return BLOCKED_ROOMS.some((b) => {
    if (String(b.room) !== String(room)) return false;
    // overlap: booking ทับช่วงที่บล็อกถ้า checkIn < to และ checkOut > from
    return checkIn < b.to && checkOut > b.from;
  });
}
function getRoomLabel(num) {
  const type = ROOM_TYPE_MAP[String(num).trim()];
  return type ? num + " " + type : num;
}
function getRoomTypeFromName(roomName) {
  const types = [...new Set(Object.values(ROOM_TYPE_MAP))];
  const n = roomName.toLowerCase();
  const matched = types.find(t => n.includes(t.toLowerCase()));
  return matched || null;
}
function getRoomsOfType(typeName) {
  if (!typeName) return [];
  return Object.entries(ROOM_TYPE_MAP)
    .filter(([, t]) => t === typeName)
    .map(([num]) => num);
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
function todayBKK() {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Bangkok" }))
    .toISOString().slice(0, 10);
}
function tomorrowBKK() {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Bangkok" }));
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}
function hourBKK() {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Bangkok" })).getHours();
}
function thaiDate(iso) {
  const M = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
  const d = new Date(iso + "T00:00:00");
  return d.getDate() + " " + M[d.getMonth()] + " " + (d.getFullYear() + 543);
}

// ─────────────────────────────────────────────
// Google Sheets
// ─────────────────────────────────────────────
function getSheets() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

// ─────────────────────────────────────────────
// Trigger styleSheet1 ใน GAS (sort + format Sheet1)
// ─────────────────────────────────────────────
// Retries on top of the original fire-and-forget POST — payout-income-log's
// styleSheet1() holds a ScriptLock, so a busy lock (another instance already
// running) still responds HTTP 200 but with {ok:false, skipped:true} — no
// styling actually ran. The old version here only checked that the POST
// didn't throw, logged "triggered OK" regardless, and never retried, so a
// row written by addPendingRow/appendRow right when the lock was busy could
// sit permanently unstyled (no zebra stripe, no room color, no channel
// color) until someone ran styleSheet1() manually. Ports the same fix
// loft-booking-invoice-todo's triggerStyleSheet1_() already has: check
// body.ok, not just HTTP status, and retry with backoff.
const STYLE_MAX_ATTEMPTS = 3;
const STYLE_BACKOFF_MS = [1000, 3000]; // between attempt 1→2 and 2→3

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function triggerStyleSheet1() {
  for (let attempt = 1; attempt <= STYLE_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await axios.post(GAS_STYLE_URL, { action: "styleSheet1" }, {
        headers: { "Content-Type": "application/json" },
        maxRedirects: 5,
        timeout: 30000,
        validateStatus: () => true, // inspect body.ok ourselves below
      });
      const ok = res.status === 200 && res.data && res.data.ok === true;
      if (ok) {
        if (attempt > 1) console.log(`styleSheet1: succeeded on attempt ${attempt}`);
        else console.log("styleSheet1: triggered OK");
        return;
      }
      console.error(`styleSheet1: attempt ${attempt}/${STYLE_MAX_ATTEMPTS} non-success ` +
        `(http ${res.status}) — ${JSON.stringify(res.data).slice(0, 200)}`);
    } catch (e) {
      console.error(`styleSheet1: attempt ${attempt}/${STYLE_MAX_ATTEMPTS} error — ${e.message}`);
    }
    if (attempt < STYLE_MAX_ATTEMPTS) await sleep(STYLE_BACKOFF_MS[attempt - 1]);
  }
  console.error("styleSheet1: FAILED after " + STYLE_MAX_ATTEMPTS + " attempts — Sheet1 formatting " +
    "is now stale (the row(s) just written may show no styling until styleSheet1() runs again).");
}

// Confirmed 2026-09-03: email_log has real history going back to March —
// a same-day sync run reported "email_log: 0 รายการ" and re-notified ~249
// already-logged bookings, even though the tab was fetched moments later
// and had full data. So the earlier get() call really was failing
// transiently (quota/token contention with the other systems — GAS-based
// payout-income-log / loft-booking-invoice-todo — sharing this same
// spreadsheet+service account), not returning a genuinely empty log.
// Retry with backoff here so a 1-2s collision doesn't abort the whole
// sync run; only bail out (to the caller's abort-and-alert path) if it's
// still failing after 3 tries.
const LOG_READ_MAX_ATTEMPTS = 3;
const LOG_READ_BACKOFF_MS = [1000, 3000]; // between attempt 1→2 and 2→3

async function getEmailLog(sheets) {
  let lastErr;
  for (let attempt = 1; attempt <= LOG_READ_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await sheets.spreadsheets.values.get({
        spreadsheetId: SHEET_ID,
        range: "email_log!A:F",
      });
      if (attempt > 1) console.log(`getEmailLog: succeeded on attempt ${attempt}`);
      return res.data.values || [];
    } catch (e) {
      lastErr = e;
      console.error(`getEmailLog: attempt ${attempt}/${LOG_READ_MAX_ATTEMPTS} error — ${e.message}`);
      if (attempt < LOG_READ_MAX_ATTEMPTS) await sleep(LOG_READ_BACKOFF_MS[attempt - 1]);
    }
  }
  throw lastErr;
}

async function appendEmailLog(sheets, res) {
  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: "email_log!A:F",
    valueInputOption: "RAW",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [[res.resId, res.guest, res.roomName, res.checkIn, res.checkOut, res.note]],
    },
  });
}

async function addPendingRow(sheets, res, bookingDate) {
  // A=รอยืนยัน B=ชื่อแขก C=เช็คอิน D=เช็คเอาท์ E=channel F=resId G=note H=วันจอง
  // bookingDate ควรมาจาก email.date (วันที่ LH ส่ง New Reservation email = วันที่แขกจองจริง)
  const bDate = bookingDate || new Date().toISOString().slice(0, 10);
  const resp = await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: SHEET_NAME + "!A:H",
    valueInputOption: "RAW",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [["รอยืนยัน", res.guest, res.checkIn, res.checkOut, res.channel, res.resId, res.note, bDate]],
    },
  });
  // จำนวนแขก (ผู้ใหญ่/เด็ก) → คอลัมน์ Adults/Children/Guests ของแถวที่เพิ่งเพิ่ม
  // ล้มเหลวได้โดยไม่กระทบการจอง: รอบ sync ถัดไป fillMissingGuests() จะเติมให้
  if (!res.guests) {
    console.log("guests: ไม่พบจำนวนแขกในอีเมล — " + res.resId + " (" + res.channel + ") จะแสดง \"ไม่ระบุ\"");
    return;
  }
  try {
    const rm = String(((resp.data || {}).updates || {}).updatedRange || "").match(/!A(\d+):/);
    if (rm) await writeGuestsToRow(sheets, SHEET_ID, SHEET_NAME, parseInt(rm[1], 10), res.guests);
  } catch (e) {
    console.error("guests: เขียนจำนวนแขกลงชีตไม่สำเร็จ (" + res.resId + "): " + e.message);
  }
}

// เติมจำนวนแขกให้แถวที่ยังว่าง — ใช้ได้ทั้งกรณีอีเมลคู่มาช้ากว่าอีเมลจอง และ backfill booking เดิมที่ยังอยู่ในช่วง 4 เดือน
async function fillMissingGuests(sheets, parsed, guestIndex) {
  const got = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: SHEET_NAME + "!A:Z" });
  const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // วันนี้เวลาไทย
  const todo = planGuestFills(got.data.values || [], parsed, guestIndex, today);
  return writeGuestsToRows(sheets, SHEET_ID, SHEET_NAME, todo);
}

// ─────────────────────────────────────────────
// ตรวจห้องว่างตามช่วงวันที่
// ─────────────────────────────────────────────
// คืน subset ของ candidateRooms ที่ไม่มีการจองทับซ้อนกับ [newCheckIn, newCheckOut)
async function getAvailableRooms(sheets, candidateRooms, newCheckIn, newCheckOut) {
  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: SHEET_NAME + "!A:G",
  });
  const rows = result.data.values || [];

  const occupiedRooms = new Set();
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 4) continue;

    const roomCol  = (row[0] || "").trim();
    // ข้ามแถวที่รอยืนยัน/ยกเลิก/ว่าง (รวมถึง "203 ยกเลิก" / "203 cancel")
    if (!roomCol || roomCol === "รอยืนยัน" || /cancel|ยกเลิก/i.test(roomCol)) continue;

    // roomCol อาจเป็น "103 Elegance" → ดึงเฉพาะตัวเลขหน้า
    const roomNum = roomCol.split(/\s+/)[0];
    if (!candidateRooms.includes(roomNum)) continue;

    const existIn  = normalizeDate(row[2] || "");
    const existOut = normalizeDate(row[3] || "");
    if (!existIn || !existOut) continue;

    // overlap: existIn < newCheckOut  AND  existOut > newCheckIn
    if (existIn < newCheckOut && existOut > newCheckIn) {
      occupiedRooms.add(roomNum);
      console.log(`  ห้อง ${roomNum} ถูกจองอยู่ (${existIn}→${existOut}) ทับ (${newCheckIn}→${newCheckOut})`);
    }
  }

  const available = candidateRooms.filter(r => !occupiedRooms.has(r));
  console.log(`getAvailableRooms [${candidateRooms.join(",")}] ${newCheckIn}→${newCheckOut}: ว่าง=[${available.join(",")}]`);
  return available;
}

async function updateRoomInSheet(sheets, resId, roomNumber) {
  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: SHEET_NAME + "!A:Z",
  });
  const rows = result.data.values || [];
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i][5] || "").trim() === resId) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID,
        range: SHEET_NAME + "!A" + (i + 1),
        valueInputOption: "RAW",
        requestBody: { values: [[roomNumber]] },
      });
      return { guest: rows[i][1], checkIn: rows[i][2], note: rows[i][6] || "", guests: guestsFromRow(rows[i], guestColIndexes(rows[0])) };
    }
  }
  return null;
}

// ─────────────────────────────────────────────
// ส่ง LINE
// ─────────────────────────────────────────────
const LINE_TOKEN_BACKUP = process.env.LINE_CHANNEL_ACCESS_TOKEN_BACKUP || "";
const LINE_GROUP_BACKUP = process.env.LINE_GROUP_ID_BACKUP || "";
const ADMIN_ID_BACKUP   = process.env.ADMIN_USER_ID_BACKUP || "";
const REDIS_URL         = process.env.UPSTASH_REDIS_REST_URL  || "";
const REDIS_TOKEN       = process.env.UPSTASH_REDIS_REST_TOKEN || "";

async function redisGet(key) {
  if (!REDIS_URL) return null;
  try {
    const res = await axios.get(`${REDIS_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });
    if (!res.data.result) return null;
    return JSON.parse(res.data.result);
  } catch { return null; }
}

async function redisSet(key, value) {
  if (!REDIS_URL) return false;
  try {
    const res = await axios.get(`${REDIS_URL}/set/${encodeURIComponent(key)}/${encodeURIComponent(JSON.stringify(value))}`, {
      headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });
    return res.data.result === "OK";
  } catch (e) { console.error("Redis SET error:", e.message); return false; }
}

async function redisDel(key) {
  if (!REDIS_URL) return false;
  try {
    const res = await axios.get(`${REDIS_URL}/del/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });
    return res.data.result >= 1;
  } catch (e) { console.error("Redis DEL error:", e.message); return false; }
}

async function linePushWithToken(to, text, token) {
  const res = await axios.post(
    "https://api.line.me/v2/bot/message/push",
    { to, messages: typeof text === "string" ? [{ type: "text", text }] : (Array.isArray(text) ? text : [text]) }, // text = สตริง | message object (เช่น Flex) | array
    { headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } }
  );
  console.log("[linePush] OK to=" + to.slice(0,10) + "... status=" + res.status);
}

async function linePush(to, text) {
  // เช็ค Redis flag ก่อน — ถ้า admin สลับ OA แล้วใช้ backup ทันที
  const useBackup = await redisGet("use_backup_oa");
  if (useBackup === "1" && LINE_TOKEN_BACKUP) {
    const target = (to === LINE_GROUP && LINE_GROUP_BACKUP) ? LINE_GROUP_BACKUP
                 : (to === ADMIN_ID   && ADMIN_ID_BACKUP)   ? ADMIN_ID_BACKUP
                 : to;
    console.log("[LINE] Redis flag use_backup_oa=1 — ใช้ OA สำรอง");
    try {
      await linePushWithToken(target, text, LINE_TOKEN_BACKUP);
    } catch (e2) {
      const b2 = e2.response?.data ? JSON.stringify(e2.response.data) : e2.message;
      console.error("[linePush] FAIL backup to=" + target + " error=" + b2);
    }
    return;
  }
  // ใช้ OA หลักตามปกติ
  try {
    await linePushWithToken(to, text, LINE_TOKEN);
  } catch (e) {
    const body = e.response?.data ? JSON.stringify(e.response.data) : e.message;
    const isQuotaErr = e.response?.data?.message?.includes("monthly limit");
    if (isQuotaErr && LINE_TOKEN_BACKUP) {
      console.warn("[LINE] quota หมด — fallback ไป OA สำรอง");
      const target = (to === LINE_GROUP && LINE_GROUP_BACKUP) ? LINE_GROUP_BACKUP
                   : (to === ADMIN_ID   && ADMIN_ID_BACKUP)   ? ADMIN_ID_BACKUP
                   : to;
      try {
        await linePushWithToken(target, text, LINE_TOKEN_BACKUP);
      } catch (e2) {
        const b2 = e2.response?.data ? JSON.stringify(e2.response.data) : e2.message;
        console.error("[linePush] FAIL backup to=" + target + " error=" + b2);
      }
    } else {
      console.error("[linePush] FAIL to=" + to + " error=" + body);
    }
  }
}

async function sendNewBookingToAdmin(res, roomLabel, status = null, availableRooms = null) {
  // roomLabel: ห้องที่ auto-assign แล้ว  |  status: "conflict" = ไม่มีห้องว่าง
  // availableRooms: (เฉพาะกรณี conflict) ห้องที่ยังว่างจริงตามปฏิทิน แม้จะถูก hold/block ไปในรอบนี้ก็ตาม
  const depositLine = res.isAirbnb ? "" : "\n\u{1F4B0} เก็บมัดจำ 3,000 บาท";
  const sep = "\u2500".repeat(25);
  const roomType = getRoomTypeFromName(res.roomName || "");
  const matchedRooms = getRoomsOfType(roomType);

  let roomLine, hintLine;
  if (roomLabel) {
    roomLine = "\u{1F511} " + roomLabel + " (กำหนดอัตโนมัติ)";
    hintLine = "\u{2139}\uFE0F แจ้งเพื่อทราบ ไม่ต้องตอบกลับ";
  } else if (status === "conflict") {
    roomLine = "\u26A0\uFE0F " + (roomType || "(ไม่ทราบ type)") + " \u2014 ไม่มีห้องว่างช่วงนี้!";
    // ใช้ห้องที่ว่างจริงตามปฏิทิน (availableRooms) ถ้ามีให้มา แทนการแสดง "ห้องทั้งหมดของ type นี้"
    // ซึ่งอาจรวมห้องที่ถูกจองซ้อนอยู่แล้ว และทำให้ admin เลือกห้องที่ไม่ว่างจริงไปโดยไม่รู้ตัว
    if (availableRooms && availableRooms.length > 0) {
      hintLine = "\u{1F447} กรุณาตรวจสอบและระบุห้อง (ว่างจริง): " + availableRooms.join(", ");
    } else if (availableRooms && availableRooms.length === 0) {
      hintLine = "\u{1F447} ไม่มีห้องว่างจริงเลยในช่วงนี้ — โปรดตรวจสอบด้วยตนเองก่อนระบุห้อง: " + matchedRooms.join(", ");
    } else {
      hintLine = "\u{1F447} กรุณาตรวจสอบและระบุห้อง: " + matchedRooms.join(", ");
    }
  } else if (matchedRooms.length > 1) {
    roomLine = "\u{1F6CF} " + (roomType || "(รอระบุห้อง)");
    hintLine = "\u{1F447} ตอบกลับห้องไหน: " + matchedRooms.join(" หรือ ");
  } else {
    roomLine = "\u{1F6CF} (รอระบุห้อง)";
    hintLine = "\u{1F447} ตอบกลับแค่ตัวเลข เช่น  204";
  }

  const msg =
    "\n\u{1F514} จองใหม่!\n" + sep + "\n" +
    "\u{1F464} " + res.guest + "\n" +
    guestsLine(res.guests) + "\n" +
    roomLine + "\n" +
    "\u{1F4C5} " + thaiDate(res.checkIn) + " \u2192 " + thaiDate(res.checkOut) + "\n" +
    "\u{1F4CC} " + res.channel +
    depositLine + "\n" + sep + "\n" +
    hintLine;
  const isAction = !roomLabel; // ต้องให้แอดมินตอบเลขห้อง → เน้นแถบสีเหลือง/แดง
  const out = FC.useCards()
    ? FC.buildEventFlex({
        title: "🔔 จองใหม่!", sub: res.channel,
        info: [["แขก", res.guest], ["จำนวนแขก", guestsLine(res.guests)], ["ห้อง", roomLine], ["เข้าพัก", thaiDate(res.checkIn) + " → " + thaiDate(res.checkOut)], ["มัดจำ", res.isAirbnb ? "" : "เก็บมัดจำ 3,000 บาท"]],
        callout: isAction
          ? { title: hintLine, bg: status === "conflict" ? FC.C.redBg : FC.C.amberBg, fg: status === "conflict" ? FC.C.redTx : FC.C.amberTx }
          : { title: hintLine, bg: FC.C.greenBg, fg: FC.C.greenTx },
        altText: "จองใหม่: " + res.guest + " " + thaiDate(res.checkIn) + " → " + thaiDate(res.checkOut) + " (" + res.channel + ")" })
    : msg;
  await linePush(ADMIN_ID, out);
  console.log("แจ้ง admin: " + res.resId + (roomLabel ? " [auto=" + roomLabel + "]" : status === "conflict" ? " [CONFLICT]" : ""));

  // ถ้าข้อความนี้รอให้แอดมินตอบเลขห้อง → จำ resId ของ booking นี้ไว้ใน Redis
  // เพื่อให้ handleLineReply ผูกคำตอบกับ booking ที่ถามจริง แทนการเดาแถวล่างสุดในชีต
  if (!roomLabel) {
    await redisSet("pending_room_resid", res.resId);
  }
}

async function sendConfirmToAdmin(resId, roomNumber, guest) {
  await linePush(ADMIN_ID, "\u2705 อัปเดตแล้ว!\n" + guest + "\nห้อง " + roomNumber + " (" + resId + ")");
}

async function sendUrgentToGroup(roomNumber, guest, checkIn, note, guests) {
  const depositLine = note ? "\n\u{1F4B0} " + note : "";
  const sep = "\u2500".repeat(25);
  const dayLabel = checkIn === todayBKK() ? "เช็คอินวันนี้" : "เช็คอินพรุ่งนี้";
  const msg =
    "\n\u{1F6A8} จองใหม่! " + dayLabel + "\n" + sep + "\n" +
    "\u{1F511} ห้อง " + roomNumber + "  \u2014  " + guest + "\n" +
    guestsLine(guests) + "\n" +
    "\u{1F4C5} เช็คอิน " + thaiDate(checkIn) +
    depositLine + "\n" + sep;
  const out = FC.useCards()
    ? FC.buildEventFlex({
        title: "🚨 จองใหม่! " + dayLabel, sub: "ห้อง " + roomNumber,
        info: [["ห้อง", roomNumber], ["แขก", guest], ["จำนวนแขก", guestsLine(guests)], ["เช็คอิน", thaiDate(checkIn)]],
        note: note || "", altText: "จองใหม่ " + dayLabel + " ห้อง " + roomNumber + " (" + guest + ")" })
    : msg;
  await linePush(LINE_GROUP, out);
  console.log("แจ้งกลุ่มแม่บ้าน (urgent): ห้อง " + roomNumber);
}

// ─────────────────────────────────────────────
// Parse อีเมล
// ─────────────────────────────────────────────
function extractText(email) {
  if (email.text && email.text.trim().length > 20) return email.text;
  if (email.html) {
    return email.html
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ").trim();
  }
  return "";
}

// ถ้าอีเมลไม่ระบุปี isoDate() จะเติมปีปัจจุบันให้ทั้งสองวัน — การจองข้ามปี (เช่น 31 Oct -> 31 Jan)
// จะได้ checkOut ก่อน checkIn. ถ้าเกิดแบบนั้นให้ดัน checkOut ไปปีถัดไป
function fixYearRollover(checkIn, checkOut) {
  if (checkIn && checkOut && checkOut < checkIn) {
    const y = parseInt(checkOut.slice(0, 4), 10) + 1;
    const fixed = y + checkOut.slice(4);
    console.log("🗓️ fixYearRollover: checkOut " + checkOut + " < checkIn " + checkIn + " -> " + fixed);
    return fixed;
  }
  return checkOut;
}

// อีเมลบางแบบ (LH New Reservation) ไม่ระบุปี — อิงวันที่ของอีเมล ไม่ใช่วันที่ตอนรันสคริปต์
// ถ้าวันที่ย้อนหลังวันอีเมลเกิน 60 วัน แปลว่าเป็นของปีถัดไป (จอง ธ.ค. เข้าพัก ม.ค.)
function inferYear(month, day, refDate) {
  const parsed = refDate ? new Date(refDate) : new Date();
  const ref = isNaN(parsed) ? new Date() : parsed;
  const year = new Date(ref.getTime() + 7 * 3600 * 1000).getUTCFullYear(); // เวลาไทย
  const tooOld = Date.UTC(year, month - 1, day) < ref.getTime() - 60 * 86400000;
  return tooOld ? year + 1 : year;
}

function isoDate(str, refDate) {
  const months = {
    // English full
    january:1, february:2, march:3, april:4, may:5, june:6,
    july:7, august:8, september:9, october:10, november:11, december:12,
    // English short (Airbnb format: "Jun 20", "Jul 12")
    jan:1, feb:2, mar:3, apr:4, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12,
    // Thai
    "มกราคม":1, "กุมภาพันธ์":2, "มีนาคม":3, "เมษายน":4,
    "พฤษภาคม":5, "มิถุนายน":6, "กรกฎาคม":7, "สิงหาคม":8,
    "กันยายน":9, "ตุลาคม":10, "พฤศจิกายน":11, "ธันวาคม":12,
  };
  const clean = str.replace(/(\d+)(st|nd|rd|th)/i, "$1").replace(/,/g, "").trim();
  const parts = clean.split(/\s+/);
  // รองรับ "Month DD [YYYY]" (Airbnb: "Jun 20" หรือ "June 20, 2026") และ "DD Month YYYY"
  const shortMonth = (s) => {
    const m = months[s.toLowerCase()] || months[s.toLowerCase().substring(0,3)];
    return m || null;
  };
  if (shortMonth(parts[0])) {
    const mon = shortMonth(parts[0]);
    const day = parseInt(parts[1]);
    const year = parts[2] ? parseInt(parts[2]) : inferYear(mon, day, refDate);
    if (day && mon) return year + "-" + String(mon).padStart(2,"0") + "-" + String(day).padStart(2,"0");
  }
  const day = parseInt(parts[0]), mon = months[(parts[1]||"").toLowerCase()] || months[parts[1]];
  const year = parts[2] ? parseInt(parts[2]) : inferYear(mon, day, refDate);
  if (!day || !mon) return null;
  return year + "-" + String(mon).padStart(2,"0") + "-" + String(day).padStart(2,"0");
}

// ─────────────────────────────────────────────
// Airbnb Direct Email Parser (ห้อง 363 Mycondo)
// Listing IDs ของ 363 Mycondo บน Airbnb: 18163498, 17444947
// ─────────────────────────────────────────────
const MYCONDO_LISTING_IDS = new Set(["18163498", "17444947"]);

const { parseAirbnbStayDates } = require("./airbnb-dates.js");

function parseAirbnbDirectEmail(email) {
  const subject = email.subject || "";

  // ตรวจ subject ก่อน — ต้องเป็น "Reservation confirmed" จาก Airbnb
  if (!/Reservation confirmed/i.test(subject)) return null;

  // ใช้ HTML body สำหรับ Airbnb (text body มีแค่ tracking pixel)
  const textBody = email.text || "";
  const rawHtml  = email.html || "";

  // ดึง href URLs ออกมาก่อน strip tags (listing ID อยู่ใน href)
  const hrefUrls = [];
  rawHtml.replace(/href="([^"]+)"/gi, (_, url) => hrefUrls.push(url));

  const htmlBody = rawHtml
    ? rawHtml
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&#x27;/gi, "'")
        .replace(/\s+/g, " ").trim()
    : "";

  // combined = subject + text + hrefs (text body มีวันที่, hrefs มี listing ID)
  const combined = subject + "\n" + textBody + "\n" + hrefUrls.join("\n");

  // ตรวจ listing ID จาก hrefs — ถ้าไม่ใช่ Mycondo ให้ return null
  const listingMatch = combined.match(/(?:rooms?|listing)[\/?=]+(\d{6,})/i);
  const listingId = listingMatch ? listingMatch[1] : null;
  if (!listingId || !MYCONDO_LISTING_IDS.has(listingId)) return null;

  // Guest name จาก subject
  const guestMatch = subject.match(/Reservation confirmed\s*[-–]\s*(.+?)\s+arrives/i);
  const guest = guestMatch ? guestMatch[1].trim() : null;

  // Confirmation code — text body ใช้ "CONFIRMATION CODE\nXXXX" (all caps, newline)
  const confMatch = combined.match(/CONFIRMATION CODE\s+([A-Z0-9]{6,12})/i)
                 || combined.match(/Confirmation code[:\s]+([A-Z0-9]{6,12})/i);
  const confCode = confMatch ? confMatch[1] : null;

  // วันที่จาก HTML: <...class="heading2...">Sat, Jun 20<  และ  >Sun, Jul 12<
  // Airbnb email มี 2 วัน (checkin, checkout) ใน format "Day, Mon DD"
  const htmlDates = [];
  rawHtml.replace(/>((Mon|Tue|Wed|Thu|Fri|Sat|Sun), (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2})</g,
    (_, d) => htmlDates.push(d));
  // Fallback 1: text body / combined สองวันติดกัน
  const dateLineMatch = combined.match(
    /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+([A-Za-z]+ \d{1,2})\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+([A-Za-z]+ \d{1,2})/
  );
  // Fallback 2: "will arrive on" / "check out on"
  const inMatchFb  = combined.match(/will arrive on ([A-Za-z]+ \d{1,2},?\s*\d{0,4})/i);
  const outMatchFb = combined.match(/check out on ([A-Za-z]+ \d{1,2},?\s*\d{0,4})/i);
  // Fallback 3: subject "arrives MMM DD" — ได้แค่ checkin (checkout จาก htmlBody ถ้ามี)
  const subjectInMatch = subject.match(/arrives\s+([A-Za-z]+ \d{1,2})/i);
  // Fallback 4: htmlBody stripped text — ดึงวันที่คู่จาก "Mon DD - Mon DD" หรือ "Mon DD to Mon DD"
  const htmlBodyDates = [];
  htmlBody.replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/gi,
    (_, m, d) => htmlBodyDates.push(m + " " + d));

  // 1) ตัวอ่านหลัก: บล็อก "Check-in / Checkout" (มีปี/ตรวจวันในสัปดาห์/บังคับ out > in)
  let checkIn, checkOut;
  const stay = parseAirbnbStayDates(textBody) || parseAirbnbStayDates(htmlBody);
  if (stay) {
    checkIn  = stay.checkIn;
    checkOut = stay.checkOut;
  } else if (htmlDates.length >= 2) {
    // 2) รูปแบบเก่า (legacy fallback)
    checkIn  = isoDate(htmlDates[0], email.date);
    checkOut = isoDate(htmlDates[1], email.date);
  } else if (dateLineMatch) {
    checkIn  = isoDate(dateLineMatch[1], email.date);
    checkOut = isoDate(dateLineMatch[2], email.date);
  } else if (inMatchFb && outMatchFb) {
    checkIn  = isoDate(inMatchFb[1], email.date);
    checkOut = isoDate(outMatchFb[1], email.date);
  } else {
    // ไม่ใช้ htmlBodyDates/subject เดาอีกต่อไป: เคยหยิบ "arrives Feb 3" ซ้ำเป็น check-out
    checkIn  = null;
    checkOut = null;
  }

  if (!stay) checkOut = fixYearRollover(checkIn, checkOut);

  // กันวันผิด: ต้องเข้าพักอย่างน้อย 1 คืน
  if (checkIn && checkOut && checkOut <= checkIn) {
    console.log("❌ parseAirbnbDirect: checkOut <= checkIn (" + checkIn + " -> " + checkOut + ") — ไม่ส่งการ์ด");
    checkIn = null;
    checkOut = null;
  }

  if (!guest || !checkIn || !checkOut) {
    console.log("❌ parseAirbnbDirect FAIL: listing=" + listingId + " guest=" + guest + " in=" + checkIn + " out=" + checkOut);
    return null;
  }

  const resId = confCode ? "ABB-" + confCode + "-" + checkIn.replace(/-/g,"") : "ABB-363-" + checkIn.replace(/-/g,"");
  console.log("✅ parseAirbnbDirect OK: " + resId + " | " + guest + " | " + checkIn + " -> " + checkOut);
  return { resId, guest, roomName: "363", checkIn, checkOut, channel: "Airbnb", isAirbnb: true, note: "" };
}

// แปลงวันที่ใน Sheet → ISO (รองรับทั้ง YYYY-MM-DD และ DD/MM/YYYY)
function normalizeDate(str) {
  if (!str) return "";
  // Date object
  if (str instanceof Date) {
    // Use Bangkok offset (+7) to avoid UTC shift causing date to slip by 1 day
    const bkk = new Date(str.getTime() + 7 * 60 * 60 * 1000);
    return bkk.toISOString().slice(0, 10);
  }
  if (typeof str === "object") {
    const d = new Date(str);
    if (!isNaN(d)) {
      const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
      return bkk.toISOString().slice(0, 10);
    }
  }
  str = String(str).trim();
  // already YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  // Slash-separated: D/M/YYYY or M/D/YYYY
  // Disambiguate: if first number > 12 → must be day (D/M/YYYY); else assume D/M/YYYY (Thai convention)
  const slash = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    let d = parseInt(slash[1], 10), m = parseInt(slash[2], 10), y = parseInt(slash[3], 10);
    // If first > 12 it's definitely the day; otherwise treat as D/M (Thai)
    // Exception: if second > 12, it must be day → swap (M/D US format slipped in)
    if (m > 12) { [d, m] = [m, d]; }
    return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }
  // Dash-separated: DD-MM-YYYY
  const dmy = str.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (dmy) {
    let d = parseInt(dmy[1], 10), m = parseInt(dmy[2], 10), y = parseInt(dmy[3], 10);
    if (m > 12) { [d, m] = [m, d]; }
    return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }
  // JS Date string e.g. "Thu Jun 18 2026 00:00:00 GMT+0700" — parse with BKK offset correction
  if (str.length > 10) {
    const jsDate = new Date(str);
    if (!isNaN(jsDate)) {
      // Shift to BKK (+7) before slicing to avoid midnight UTC rolling back 1 day
      const bkk = new Date(jsDate.getTime() + 7 * 60 * 60 * 1000);
      return bkk.toISOString().slice(0, 10);
    }
  }
  return str;
}

// ดึงชื่อ OTA จาก keyword — ไม่สนว่าหลัง channel จะมี trailing text อะไรตามมา
function normalizeChannel(rawChannel, subject, body) {
  const all = (rawChannel || "") + " " + (subject || "") + " " + (body || "").substring(0, 500);
  if (/airbnb/i.test(all))           return "Airbnb";
  if (/booking\.com/i.test(all))     return "Booking";
  if (/trip\.com|tripcom/i.test(all))return "Trip";
  if (/expedia/i.test(all))          return "Expedia";
  if (/agoda/i.test(all))            return "Agoda";
  if (/direct|ตรง/i.test(all))       return "Direct";
  // fallback: เอาแค่คำแรกของ rawChannel
  return (rawChannel || "Other").trim().split(/\s+/)[0];
}

// LH ส่งอีเมลจองใหม่บาง booking (พบกับ Expedia/EPS) เป็น template ตารางละเอียด
// แทนที่จะเป็นประโยคเดียว "booked the...for...to...on..." — subject ก็ไม่มีคำว่า
// "New Reservation" ด้วย เช่น "Expedia Booking for # 2506573631 for Antov, Pranee, Arriving 18-Jul-2026"
function parseExpediaDetailEmail(email) {
  const subject = email.subject || "";
  if (!/Booking for #\s*\d+/i.test(subject)) return null;

  const rawHtml = email.html || "";
  const body = extractText(email);
  if (!body) return null;

  // ต้องเป็น banner "New Reservation" เท่านั้น — กันไม่ให้หลุดมาจากอีเมล modify/cancel
  // ที่อาจใช้ subject ใกล้เคียงกันในอนาคต
  if (!/New\s+Reservation/i.test(body)) return null;

  const guestMatch = body.match(/Guest:\s*([^\n]+?)\s*Age:/i);
  const inMatch  = body.match(/Check-in:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  const outMatch = body.match(/Check-out:\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  const roomMatch = rawHtml.match(/ROOM\s*-\s*Loft\s*-\s*([^<]+?)\s*-\s*\d+\/\d+/i)
                 || body.match(/ROOM\s*-\s*Loft\s*-\s*(.+?)\s*-\s*\d+\/\d+/i);

  if (!guestMatch || !inMatch || !outMatch) {
    console.log("parseExpediaDetail FAIL: guest=" + !!guestMatch + " in=" + !!inMatch + " out=" + !!outMatch);
    return null;
  }

  const guest    = guestMatch[1].trim();
  const checkIn  = isoDate(inMatch[1].replace(/-/g, " "), email.date);
  let checkOut = isoDate(outMatch[1].replace(/-/g, " "), email.date);
  const roomName = roomMatch ? roomMatch[1].trim() : "";
  const channel  = normalizeChannel("", subject, body); // subject มีคำว่า "Expedia" อยู่แล้ว

  checkOut = fixYearRollover(checkIn, checkOut);

  if (!checkIn || !checkOut) {
    console.log("parseExpediaDetail FAIL (date): in=" + checkIn + " out=" + checkOut);
    return null;
  }

  const guestKey = guest.toLowerCase().replace(/[^a-z]/g, "").substring(0, 10) || Buffer.from(guest).toString("hex").substring(0, 10);
  // ใช้ prefix table เดียวกับ parseEmail() ทั่วไป ไม่ hardcode แค่ EXP/OTH
  // เพราะ template ตารางละเอียดนี้เจอกับ Booking.com/Trip บางฉบับด้วย ไม่ใช่แค่ Expedia
  const prefix   = /airbnb/i.test(channel)  ? "ABB" :
                    /direct/i.test(channel)  ? "DBK" :
                    /booking/i.test(channel) ? "BKC" :
                    /expedia/i.test(channel) ? "EXP" :
                    /trip/i.test(channel)    ? "TRP" : "OTH";
  const emailDateStr = email.date
    ? new Date(email.date).toISOString().slice(0, 10).replace(/-/g, "")
    : new Date().toISOString().slice(0, 10).replace(/-/g, "");
  // LH ส่งอีเมล 2 แบบ (summary sentence + detail table) สำหรับ booking เดียวกัน ห่างกันไม่กี่วินาที
  // ใช้สูตร resId เดียวกับ parseEmail() ทั่วไป (prefix+guestKey+emailDate) เพื่อให้ resId ตรงกัน
  // แล้ว dedupe กันเองผ่าน notifiedIds.has() ใน syncEmails() — ไม่ใช้ Booking Confirmation Id
  // เพราะจะได้ resId คนละอันกับอีเมล summary แล้วเข้า Sheet1 ซ้ำ 2 แถว
  const resId = prefix + "-" + guestKey + "-" + emailDateStr;

  console.log("✅ parseExpediaDetail OK: " + resId + " | " + guest + " | " + channel + " | " + checkIn + " -> " + checkOut);
  return { resId, guest, roomName, checkIn, checkOut, channel, isAirbnb: false, note: "มัดจำ 3,000 บาท" };
}

function parseEmail(email) {
  // ── ลอง Airbnb direct parser ก่อน (363 Mycondo) ────────────────────────
  const airbnbDirect = parseAirbnbDirectEmail(email);
  if (airbnbDirect) return airbnbDirect;

  // ── ลอง Expedia/EPS detail-table template ──────────────────────────────
  const expediaDetail = parseExpediaDetailEmail(email);
  if (expediaDetail) return expediaDetail;

  const body = extractText(email);
  const subject = email.subject || "";
  if (!body || body.length < 20) return null;

  const cleaned = body.replace(/(?:New\s+Reservation\s+(?:\d+\s+)?)+/gi, " ").replace(/\s+/g, " ").trim();

  let guest, roomName, checkIn, checkOut, channel;

  // ── English pattern ──────────────────────────────────────────────────────
  // "{guest} booked the {room} for {checkIn} to {checkOut} on {channel}"
  const mEn = cleaned.match(
    /([\p{L}\u4e00-\u9fff][\p{L}\u4e00-\u9fff\w\s,.''-]{1,50}?)\s+booked\s+the\s+(.+?)\s+for\s+(.+?)\s+to\s+(.+?)\s+on\s+([^\n\r]+)/imu
  );

  // ── Thai pattern ─────────────────────────────────────────────────────────
  // "{guest} จองห้อง {room} สำหรับวันที่ {checkIn} ถึง {checkOut} ทาง {channel}"
  const mTh = cleaned.match(
    /([\p{L}\u4e00-\u9fff][\p{L}\u4e00-\u9fff\w\s,.''-]{1,50}?)\s+จองห้อง\s+(.+?)\s+สำหรับวันที่\s+(.+?)\s+ถึง\s+(.+?)\s+ทาง\s+([^\n\r(]+)/imu
  );

  if (mEn) {
    guest    = mEn[1].trim();
    roomName = mEn[2].trim();
    checkIn  = isoDate(mEn[3].trim(), email.date);
    checkOut = isoDate(mEn[4].trim(), email.date);
    channel  = normalizeChannel(mEn[5], subject, body);
  } else if (mTh) {
    guest    = mTh[1].trim();
    roomName = mTh[2].trim();
    checkIn  = isoDate(mTh[3].trim(), email.date);
    checkOut = isoDate(mTh[4].trim(), email.date);
    channel  = normalizeChannel(mTh[5], subject, body);
  } else {
    console.log("parse FAIL (no match): subject=" + subject.substring(0, 80));
    console.log("parse FAIL body(200):", cleaned.substring(0, 200));
    return null;
  }

  checkOut = fixYearRollover(checkIn, checkOut);

  if (!checkIn || !checkOut) {
    console.log("parse FAIL (date): in=" + checkIn + " out=" + checkOut);
    return null;
  }

  const guestKey  = guest.toLowerCase().replace(/[^a-z]/g, "").substring(0, 10) || Buffer.from(guest).toString("hex").substring(0, 10);
  const isAirbnb  = /airbnb/i.test(channel);
  const prefix    = /airbnb/i.test(channel)  ? "ABB" :
                    /direct/i.test(channel)  ? "DBK" :
                    /booking/i.test(channel) ? "BKC" :
                    /expedia/i.test(channel) ? "EXP" :
                    /trip/i.test(channel)    ? "TRP" : "OTH";
  // ใช้วันที่รับอีเมล (email.date) เป็น booking date ใน fallback resId
  // ไม่ใช้ checkIn เพราะจะทำให้วันจองดูเหมือนวันเช็คอิน (ผิดความหมาย)
  const emailDateStr = email.date
    ? new Date(email.date).toISOString().slice(0, 10).replace(/-/g, "")
    : new Date().toISOString().slice(0, 10).replace(/-/g, "");
  // ห้ามใช้ confirmation code เป็น resId (เคยทำมาก่อน) เพราะ parseExpediaDetailEmail()
  // ใช้สูตร prefix+guestKey+emailDate เสมอ — ถ้าที่นี่ใช้ code แทน จะได้ resId คนละอันกับ
  // อีเมล detail-table ของ booking เดียวกัน แล้ว dedupe ที่ notifiedIds.has() จับไม่ได้ → เข้า Sheet1 ซ้ำ
  const resId     = prefix + "-" + guestKey + "-" + emailDateStr;

  console.log("parse OK: " + resId + " | " + guest + " | " + channel + " | " + checkIn + " -> " + checkOut);

  return { resId, guest, roomName, checkIn, checkOut, channel, isAirbnb, note: isAirbnb ? "" : "มัดจำ 3,000 บาท" };
}

// ─────────────────────────────────────────────
// รับ Reply เลขห้องจาก LINE (admin ส่วนตัว)
// ─────────────────────────────────────────────
async function handleLineReply(messageText, sourceId) {
  // รับจาก admin ส่วนตัว — ทั้ง OA หลักและ OA สำรอง (LINE user ID ต่างกันคนละ OA)
  if (sourceId !== ADMIN_ID && sourceId !== ADMIN_ID_BACKUP) return;

  // ─── ยกเลิกการจอง ───────────────────────────
  const cancelMatch = messageText.trim().match(/^ยกเลิก\s+(.+)$/i);
  if (cancelMatch) {
    const guestName = cancelMatch[1].trim().toLowerCase();
    const sheets = getSheets();
    const result = await sheets.spreadsheets.values.get({
      spreadsheetId: SHEET_ID,
      range: SHEET_NAME + "!A:Z",
    });
    const rows = result.data.values || [];
    const guestIdx = guestColIndexes(rows[0]);
    let found = null;
    for (let i = rows.length - 1; i >= 1; i--) {
      const rowGuest = (rows[i][1] || "").trim().toLowerCase();
      const rowStatus = (rows[i][0] || "").trim();
      if (rowGuest.includes(guestName) && rowStatus !== "ยกเลิก") {
        found = { rowIdx: i, guest: rows[i][1], room: rows[i][0], resId: rows[i][5], guests: guestsFromRow(rows[i], guestIdx) };
        break;
      }
    }
    if (!found) {
      await linePush(ADMIN_ID, "\u274C ไม่พบการจองของ " + cancelMatch[1].trim());
      return;
    }
    // เปลี่ยน checkout เป็นวันนี้ (Bangkok) เพื่อปลดล็อคห้องให้จองใหม่ได้ทันที
    const todayBKK = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Bangkok" }).slice(0, 10);
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: {
        valueInputOption: "RAW",
        data: [
          { range: SHEET_NAME + "!A" + (found.rowIdx + 1), values: [["ยกเลิก"]] },
          { range: SHEET_NAME + "!D" + (found.rowIdx + 1), values: [[todayBKK]] },
        ],
      },
    });
    await linePush(ADMIN_ID,
      "\u2705 ยกเลิกแล้ว\n" +
      "\u{1F464} " + found.guest + "\n" +
      guestsLine(found.guests) + "\n" +
      "\u{1F3E8} ห้อง " + (found.room || "รอยืนยัน") + "\n" +
      "\u{1F4CB} " + (found.resId || "-")
    );
    console.log("ยกเลิก: " + found.resId + " | " + found.guest);
    await triggerStyleSheet1();
    return;
  }

  const match = messageText.trim().match(/^(?:ห้อง\s*)?(\d{2,3}(?:\s+cancel)?)$/i);
  if (!match) return;

  const rawRoom    = match[1].trim();
  const isCancel   = /\s+cancel$/i.test(rawRoom);
  const roomNumber = isCancel
    ? getRoomLabel(rawRoom.replace(/\s+cancel$/i, '').trim()) + ' cancel'
    : getRoomLabel(rawRoom);
  const sheets = getSheets();

  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: SHEET_NAME + "!A:F",
  });
  const rows = result.data.values || [];

  // ผูกคำตอบกับ booking ที่ bot เพิ่งถามจริง (เก็บไว้ใน Redis ตอนส่งข้อความ)
  // แทนการเดาแถว "รอยืนยัน" ล่างสุดในชีต ซึ่งผิดได้ถ้ามีหลายแถวค้างพร้อมกัน
  let resId = "";
  const pendingResId = await redisGet("pending_room_resid");
  if (pendingResId) {
    const stillPending = rows.some(
      (r, i) => i >= 1 && (r[5] || "").trim() === pendingResId && (r[0] || "").trim() === "รอยืนยัน"
    );
    if (stillPending) {
      resId = pendingResId;
    } else {
      console.log("pending_room_resid (" + pendingResId + ") ไม่ตรงกับแถวรอยืนยันในชีตแล้ว — fallback ไปหาแถวล่างสุด");
    }
  }
  if (!resId) {
    for (let i = rows.length - 1; i >= 1; i--) {
      if ((rows[i][0] || "").trim() === "รอยืนยัน") {
        resId = (rows[i][5] || "").trim();
        break;
      }
    }
  }
  if (!resId) { console.log("ไม่มีการจองที่รอยืนยัน"); return; }

  // ตรวจสอบว่าห้องที่ admin ระบุเองชนกับการจองอื่นในปฏิทินหรือไม่
  // ไม่บล็อกการ assign (admin อาจตั้งใจ override เช่น back-to-back turnover) แต่แจ้งเตือนให้ตรวจสอบ
  let conflictWarning = "";
  if (!isCancel) {
    const targetRow = rows.find((r, i) => i >= 1 && (r[5] || "").trim() === resId);
    const newIn  = normalizeDate(targetRow ? (targetRow[2] || "") : "");
    const newOut = normalizeDate(targetRow ? (targetRow[3] || "") : "");
    const targetRoomNum = roomNumber.split(/\s+/)[0];
    if (newIn && newOut) {
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row || (row[5] || "").trim() === resId) continue;
        const roomCol = (row[0] || "").trim();
        if (!roomCol || roomCol === "รอยืนยัน" || /cancel|ยกเลิก/i.test(roomCol)) continue;
        if (roomCol.split(/\s+/)[0] !== targetRoomNum) continue;
        const existIn  = normalizeDate(row[2] || "");
        const existOut = normalizeDate(row[3] || "");
        if (!existIn || !existOut) continue;
        if (existIn < newOut && existOut > newIn) {
          conflictWarning = "\u26A0\uFE0F ห้อง " + targetRoomNum + " ชนกับ " + (row[1] || "ไม่ทราบชื่อ") +
            " (" + existIn + " \u2192 " + existOut + ") \u2014 โปรดตรวจสอบด้วยตนเอง";
          console.warn("[handleLineReply] conflict: " + conflictWarning);
          break;
        }
      }
    }
  }

  console.log("reply: ห้อง " + roomNumber + " -> " + resId);
  try {
    const info = await updateRoomInSheet(sheets, resId, roomNumber);
    if (!info) { console.log("ไม่เจอ resId: " + resId); return; }

    if (resId === pendingResId) await redisDel("pending_room_resid");

    await sendConfirmToAdmin(resId, roomNumber, info.guest);
    if (conflictWarning) await linePush(ADMIN_ID, conflictWarning);

    if (isCancel) {
      // ห้อง cancel → ไม่ส่งอะไรไปกลุ่มแม่บ้านเลย
      console.log('cancel booking: skip group notify | ' + roomNumber + ' | ' + info.guest);
      await triggerStyleSheet1();
      return;
    }

    const today    = todayBKK();
    const tomorrow = tomorrowBKK();
    const hour     = hourBKK();

    // วันนี้ → แจ้งทันที, พรุ่งนี้ + หลัง 19:00 → แจ้งทันที, พรุ่งนี้ + ก่อน 19:00 → รอ cron
    if (info.checkIn === today || (info.checkIn === tomorrow && hour >= 19)) {
      // ห้อง 363 (Mycondo) ไม่ส่งเข้ากลุ่มแม่บ้าน
      if (!NO_MAID_ROOMS.has(String(roomNumber))) {
        await sendUrgentToGroup(roomNumber, info.guest, info.checkIn, info.note, info.guests);
      }
    }
    await triggerStyleSheet1();
  } catch (err) {
    console.error("reply error: " + err.message);
  }
}

// ─────────────────────────────────────────────
// ดึงอีเมลจาก Gmail
// ─────────────────────────────────────────────
function fetchEmails(since) {
  return new Promise((resolve, reject) => {
    const imap = new Imap({
      user: GMAIL_USER, password: GMAIL_PASS,
      host: "imap.gmail.com", port: 993, tls: true,
      tlsOptions: { rejectUnauthorized: false },
    });
    const emails = [];

    // helper: fetch a list of uids → parsed emails
    function fetchUids(uids) {
      return new Promise((res, rej) => {
        if (!uids || uids.length === 0) return res([]);
        const fetched = [];
        const f = imap.fetch(uids, { bodies: "" });
        const tasks = [];
        f.on("message", (msg) => {
          tasks.push(new Promise((r) => {
            msg.on("body", (stream) => { simpleParser(stream, (err, parsed) => { if (!err) fetched.push(parsed); r(); }); });
          }));
        });
        f.once("end", async () => { await Promise.all(tasks); res(fetched); });
        f.once("error", rej);
      });
    }

    imap.once("ready", () => {
      imap.openBox("INBOX", true, async (err) => {
        if (err) return reject(err);

        const baseLH  = [["SINCE", since], ["FROM", "no-reply@app.littlehotelier.com"]];
        const baseABB = [["SINCE", since], ["FROM", "automated@airbnb.com"]];
        const baseTrip = [["SINCE", since], ["FROM", "noreply_htl@trip.com"]]; // ใช้ดึงจำนวนแขกเท่านั้น

        // search EN and TH subjects in parallel (both over same open connection sequentially)
        const search = (criteria) => new Promise((res, rej) =>
          imap.search(criteria, (e, uids) => e ? rej(e) : res(uids || []))
        );

        try {
          const [uidsEn, uidsTh, uidsAbb, uidsDetail, uidsTrip] = await Promise.all([
            search([...baseLH,  ["SUBJECT", "New Reservation"]]),
            search([...baseLH,  ["SUBJECT", "การจองใหม่"]]),
            search([...baseABB, ["SUBJECT", "Reservation confirmed"]]),
            search([...baseLH,  ["SUBJECT", "Booking for #"]]), // Expedia/EPS detail-table template
            search([...baseTrip, ["SUBJECT", "accepted"]]),     // Trip.com: "Booking no. #... accepted" (มี Guests (estimated))
          ]);

          // merge + deduplicate uid lists
          const allUids = [...new Set([...uidsEn, ...uidsTh, ...uidsAbb, ...uidsDetail, ...uidsTrip])];
          console.log(`พบอีเมล: LH-EN=${uidsEn.length} LH-TH=${uidsTh.length} ABB363=${uidsAbb.length} Detail=${uidsDetail.length} Trip=${uidsTrip.length} รวม=${allUids.length} ฉบับ`);

          if (allUids.length === 0) { console.log("ไม่พบอีเมลใหม่"); imap.end(); return resolve([]); }

          const fetched = await fetchUids(allUids);
          emails.push(...fetched);
          imap.end();
          resolve(emails);
        } catch (e) {
          imap.end();
          reject(e);
        }
      });
    });
    imap.once("error", reject);
    imap.connect();
  });
}

// ─────────────────────────────────────────────
// MAIN SYNC
// ─────────────────────────────────────────────
// syncEmails() ทั้งสองจุดที่เรียก (cron ทุก 30 นาที + runHotelJob ที่เรียกก่อนสรุป
// 19:00) อาจชนกันพอดีเมื่อ cron ตรงกับรอบ :00/:30 — ถ้าไม่ล็อกไว้ ตัวที่ 2 จะอ่าน
// email_log ก่อนตัวแรกเขียนเสร็จ ทำให้ insert ซ้ำ (resId เดียวกันถูกเพิ่ม 2 ครั้ง)
// syncInFlight ทำให้ผู้เรียกที่มาทีหลังรอ promise เดียวกันแทนที่จะรันซ้อนกัน
let syncInFlight = null;
function syncEmails() {
  if (syncInFlight) return syncInFlight;
  syncInFlight = _syncEmailsImpl().finally(() => { syncInFlight = null; });
  return syncInFlight;
}
async function _syncEmailsImpl() {
  console.log("[" + new Date().toLocaleString("th-TH") + "] ตรวจอีเมลใหม่...");
  try {
    const sheets = getSheets();
    let log;
    try {
      log = await getEmailLog(sheets);
    } catch (e) {
      // Reading email_log failed — do NOT proceed as if it's empty, or we'll
      // re-notify + re-insert the entire fetch window on every cron tick.
      // Abort this run and alert the admin so it gets fixed instead of
      // silently flooding LINE every 30 minutes.
      console.error("sync error: ไม่สามารถอ่าน email_log ได้ (" + e.message + ") — ยกเลิกรอบนี้ ไม่ backfill");
      try {
        await axios.post(
          `https://api.line.me/v2/bot/message/push`,
          { to: ADMIN_ID, messages: [{ type: "text", text: "⚠️ Sync ล้มเหลว: อ่าน email_log ไม่ได้ (" + e.message + ") — ข้ามรอบนี้เพื่อป้องกัน spam ซ้ำ กรุณาตรวจสอบชีท/สิทธิ์ service account" }] },
          { headers: { Authorization: `Bearer ${LINE_TOKEN}`, "Content-Type": "application/json" } }
        );
      } catch (_) { /* best-effort alert only */ }
      return;
    }
    const dataRows = (log.length > 0 && log[0][0] === "resId") ? log.slice(1) : log;
    const notifiedIds = new Set(dataRows.map((r) => r[0]).filter(Boolean));
    console.log("email_log: " + notifiedIds.size + " รายการ");

    const since = new Date();
    since.setMonth(since.getMonth() - 4);
    const emails = await fetchEmails(since);

    // จำนวนแขกอยู่ในอีเมลคู่ของแต่ละช่องทาง (Airbnb / Booking.com / Trip.com) ไม่ใช่ในอีเมลสรุปของ LH
    // → สร้าง index จากอีเมลทั้งหมดที่ดึงมา แล้วจับคู่ด้วย ชื่อแขก + วันเช็คอิน
    const guestIndex = buildGuestIndex(emails);
    const parsedForGuests = [];

    let newCount = 0;
    const heldRooms = new Set(); // ห้องที่ assign ไปแล้วในรอบนี้ (กันชนกันเมื่อมีหลาย booking พร้อมกัน)
    // parse ทุกฉบับก่อน เพื่อให้อีเมลจองคู่ (ฉบับสั้น + ฉบับ Detail) แชร์ชื่อห้องกันได้
    // ไม่ว่าฉบับไหนจะถูกอ่านก่อน (ดู room-name.js)
    const parsedEmails = emails.map((e) => (isGuestOnlyEmail(e) ? null : parseEmail(e)));
    const roomNameIndex = buildRoomNameIndex(parsedEmails);
    for (const [emailIdx, email] of emails.entries()) {
      if (isGuestOnlyEmail(email)) continue; // อีเมล Trip.com ใช้ดึงจำนวนแขกอย่างเดียว ไม่ใช่อีเมลจอง
      const res = parsedEmails[emailIdx];
      if (!res) continue;
      if (fillRoomName(res, roomNameIndex)) {
        console.log("roomName: เติมจากอีเมลคู่ -> " + res.roomName + " (" + res.resId + ")");
      }
      res.guests = lookupGuests(guestIndex, res);
      parsedForGuests.push({ resId: res.resId, guests: res.guests });
      if (notifiedIds.has(res.resId)) {
        // resId ชนกัน (เช่น แขกยกเลิกแล้วจองใหม่ในวันเดียวกัน guest+emailDate เดิม
        // ทำให้สูตร resId ได้ค่าเดิม) — เช็คว่าเป็น booking เดียวกันจริงหรือคนละอันที่ชนกัน
        // โดยเทียบ checkIn/checkOut กับที่เคย log ไว้ก่อนหน้า
        const priorRows = dataRows.filter((r) => r[0] === res.resId);
        const exactDup = priorRows.some((r) => r[3] === res.checkIn && r[4] === res.checkOut);
        if (exactDup) { console.log("แจ้งไปแล้ว: " + res.resId); continue; }
        // คนละช่วงวันที่ -> เป็น booking ใหม่จริง แค่ resId ชนกัน ใส่ suffix กันซ้ำ
        const newResId = res.resId + "-R" + res.checkIn.replace(/-/g, "");
        console.log("resId ชนกัน (" + res.resId + ") แต่วันที่ต่างกัน -> ใช้ resId ใหม่: " + newResId);
        res.resId = newResId;
        if (notifiedIds.has(res.resId)) { console.log("แจ้งไปแล้ว: " + res.resId); continue; }
      }

      // วันจอง = วันที่ LH ส่ง New Reservation email (= วันที่แขกจองจริง)
      const emailBookingDate = email.date
        ? new Date(email.date).toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      await addPendingRow(sheets, res, emailBookingDate);
      await appendEmailLog(sheets, res);

      // auto-assign: เลือกห้องว่างใน type เดียวกัน, เลขห้องน้อยก่อน
      // Mycondo 363: ถ้า roomName มี "363" หรือ "mycondo" → assign 363 ตรงๆ
      const isMycondo = /363|mycondo/i.test(res.roomName || "") || /363|mycondo/i.test(res.listingTitle || "");
      const roomType     = isMycondo ? "Mycondo" : getRoomTypeFromName(res.roomName || "");
      const candidateRooms = getRoomsOfType(roomType)
        .slice()
        .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

      let assignedRoom = null;
      if (candidateRooms.length >= 1) {
        const checkIn  = normalizeDate(res.checkIn);
        const checkOut = normalizeDate(res.checkOut);
        const available = await getAvailableRooms(sheets, candidateRooms, checkIn, checkOut);
        // กรองห้องที่ถูก assign ไปแล้วใน run นี้ (booking อื่นที่เพิ่ง process ในรอบเดียวกัน)
        // + กรองห้องที่ถูกบล็อกไว้ (เช่น ปิดปรับปรุง) ถ้า booking คาบเกี่ยวช่วงที่ปิด
        const free = available
          .filter(r => !heldRooms.has(r))
          .filter(r => !isRoomBlocked(r, checkIn, checkOut));

        if (free.length >= 1) {
          // เรียงเลขห้องน้อยก่อนแล้วเลือกตัวแรก
          free.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
          assignedRoom = free[0];
          heldRooms.add(assignedRoom);
        }
      }

      if (assignedRoom) {
        const roomLabel = getRoomLabel(assignedRoom);
        await updateRoomInSheet(sheets, res.resId, roomLabel);
        console.log("auto-assign: " + res.resId + " -> " + roomLabel);
        const today = todayBKK(), tomorrow = tomorrowBKK(), hour = hourBKK();
        if (res.checkIn === today || (res.checkIn === tomorrow && hour >= 19)) {
          // ห้อง 363 (Mycondo) ไม่ส่งเข้ากลุ่มแม่บ้าน
          if (!NO_MAID_ROOMS.has(String(assignedRoom))) {
            await sendUrgentToGroup(roomLabel, res.guest, res.checkIn, res.note, res.guests);
          }
        }
        await sendNewBookingToAdmin(res, roomLabel);
      } else if (candidateRooms.length >= 1) {
        // ทุกห้องใน type นี้ไม่ว่างในช่วงวันที่จอง (รวมที่ถูก hold ใน run นี้)
        // ส่ง availableRooms (ว่างจริงตามปฏิทิน ก่อนกรอง heldRooms/blocked) ไปให้ admin เห็นตัวเลือกที่ปลอดภัยจริง
        const checkIn  = normalizeDate(res.checkIn);
        const checkOut = normalizeDate(res.checkOut);
        const availableRooms = await getAvailableRooms(sheets, candidateRooms, checkIn, checkOut);
        await sendNewBookingToAdmin(res, null, "conflict", availableRooms);
      } else {
        await sendNewBookingToAdmin(res, null);
      }

      notifiedIds.add(res.resId);
      // Keep dataRows in sync too — the exactDup check above reads dataRows,
      // not notifiedIds. Without this, a same-run duplicate (e.g. Little
      // Hotelier's summary email + detail email for the same reservation,
      // both with identical dates) passes notifiedIds.has() but finds no
      // matching row in dataRows (still the pre-run snapshot), fails
      // exactDup, and gets a -R suffixed resId — a real duplicate row in
      // Sheet1. Confirmed 2026-09-03: AR Nonthanan (EXP-arnonthana-20260511)
      // appeared twice this way, one auto-assigned to 108, one stuck
      // "รอยืนยัน". Appending here fixes it going forward.
      dataRows.push([res.resId, res.guest, res.roomName, res.checkIn, res.checkOut, res.note]);
      newCount++;
    }
    console.log("ตรวจเสร็จ (ใหม่ " + newCount + " รายการ)");
    try {
      const filled = await fillMissingGuests(sheets, parsedForGuests, guestIndex);
      if (filled > 0) console.log("guests: เติมจำนวนแขกให้ " + filled + " แถวที่ยังว่าง");
    } catch (e) {
      console.error("guests: fillMissingGuests ล้มเหลว (ไม่กระทบการจอง): " + e.message);
    }
    if (newCount > 0) await triggerStyleSheet1();
  } catch (err) {
    console.error("sync error: " + err.message);
  }
}

module.exports = { syncEmails, handleLineReply };

console.log("Email Sync พร้อมทำงาน (ทุก 30 นาที)");
cron.schedule("*/30 * * * *", syncEmails, { timezone: "Asia/Bangkok" });
if (process.argv.includes("--sync")) { console.log("sync ทันที..."); syncEmails(); }

