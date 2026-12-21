"use strict";
// ─── การ์ดรายงานของบอท The Loft — ธีม navy/ทอง (ดีไซน์เดียวกับการ์ด "แผนวันนี้") ───
// ใช้ร่วมกันทุกรายงาน: สรุปแม่บ้าน 19:00, ยกเลิกจอง, Checkout, ย้ายห้อง, โน้ตแม่บ้าน, จองใหม่
// ปิดกลับเป็นข้อความธรรมดาได้ด้วย env BOT_CARD_FORMAT=text (ค่าเริ่มต้น = flex)

const C = {
  navy: "#071B3D", gold: "#D9B25C", ink: "#1B2A41", sub: "#C9D3E3", mute: "#7A8599",
  cream: "#FBF6E9",
  amberBg: "#FFF1D6", amberTx: "#7A4B00",
  redBg: "#FDE7E7", redTx: "#8A1C1C",
  greenBg: "#E4F3E8", greenTx: "#1D6A3B",
};

const useCards = () => (process.env.BOT_CARD_FORMAT || "flex").toLowerCase() !== "text";
const clip = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

const fx = (text, o) => Object.assign({
  type: "text", text: text == null || String(text).trim() === "" ? "-" : String(text), wrap: true, size: "sm", color: C.ink,
}, o || {});

const fxRow = (label, value) => ({ type: "box", layout: "horizontal", contents: [fx(label, { flex: 3 }), fx(value, { flex: 2, align: "end", weight: "bold" })] });
// แถวข้อมูล: ป้ายเทา ๆ ซ้าย / ค่าตัวหนาขวา (ค่ายาวได้ ขึ้นบรรทัดใหม่)
const fxInfo = (label, value) => ({
  type: "box", layout: "horizontal", spacing: "md",
  contents: [fx(label, { flex: 2, size: "xs", color: C.mute }), fx(value, { flex: 5, weight: "bold" })],
});
const fxCallout = (title, body, bg, fg) => ({
  type: "box", layout: "vertical", backgroundColor: bg, cornerRadius: "md", paddingAll: "10px", spacing: "xs",
  contents: [fx(title, { weight: "bold", color: fg }), ...(body ? [fx(body, { size: "xs", color: fg })] : [])],
});
// หัวข้อหมวด เช่น "เช็คอิน (3 ห้อง)" — ตัวทองเข้มบนพื้นขาว + เส้นบาง
const fxSection = (label) => ({
  type: "box", layout: "vertical", spacing: "sm",
  contents: [fx(label, { weight: "bold", size: "sm", color: "#9A7420" }), { type: "separator", color: "#E9E1CC" }],
});
// รายการห้อง: ป้ายเลขห้อง navy/ทองด้านซ้าย + ชื่อแขก / จำนวนแขก / โน้ต
function fxRoomItem({ room, name, meta, note, task }) {
  // room อาจเป็น "204 Allure" → ป้ายแสดงเฉพาะเลขห้อง ส่วนชื่อห้องไปอยู่บรรทัดย่อยใต้ชื่อแขก (กันป้ายถูกตัดเป็น "20…")
  const parts = String(room == null ? "" : room).trim().split(/\s+/);
  const num = parts[0] || "-", kind = parts.slice(1).join(" ");
  const sub = [kind, meta].filter(Boolean).join("  ·  ");
  const right = [fx(name, { weight: "bold" })];
  if (sub) right.push(fx(sub, { size: "xs", color: C.mute }));
  // งานที่ต้องทำกับห้องนี้ (เช่น จดมิเตอร์) — บรรทัดเด่นของตัวเอง ไม่ปนกับบรรทัดย่อยสีเทา
  if (task) right.push(fx("🔌 " + task, { size: "sm", weight: "bold", color: C.amberTx }));
  if (note) right.push(fx("📝 " + clip(String(note).replace(/\s+/g, " "), 120), { size: "xs", color: C.amberTx }));
  return {
    type: "box", layout: "horizontal", spacing: "md", backgroundColor: C.cream, cornerRadius: "md", paddingAll: "8px", alignItems: "center",
    contents: [
      { type: "box", layout: "vertical", flex: 0, width: "52px", backgroundColor: C.navy, cornerRadius: "md", paddingAll: "8px", justifyContent: "center",
        contents: [fx(num, { color: C.gold, weight: "bold", align: "center", wrap: false })] },
      { type: "box", layout: "vertical", flex: 1, spacing: "xs", contents: right },
    ],
  };
}
const fxGroup = (heading, items) => ({ type: "box", layout: "vertical", spacing: "sm", contents: [fxSection(heading), ...items.map(fxRoomItem)] });

function fxBubble({ title, sub, rows, blocks, callouts, altText, dashboardUrl, footerNote, buttons }) {
  const header = [fx(title, { color: C.gold, weight: "bold", size: "md" }), fx(sub, { color: C.sub, size: "xs" })];
  const body = [...(rows || []), ...(blocks || []), ...(callouts || [])];
  const bubble = {
    type: "bubble", size: "mega",
    header: { type: "box", layout: "vertical", backgroundColor: C.navy, paddingAll: "14px", spacing: "xs", contents: header },
    body: { type: "box", layout: "vertical", spacing: "md", paddingAll: "14px", contents: body.length ? body : [fx("-")] },
  };
  const footer = [];
  if (dashboardUrl && /^https:\/\//.test(dashboardUrl)) footer.push({ type: "button", style: "primary", color: C.gold, height: "sm", action: { type: "uri", label: "เปิดแดชบอร์ด", uri: dashboardUrl } });
  (buttons || []).forEach((b) => footer.push({ type: "button", style: "secondary", color: "#F1E7C9", height: "sm", action: { type: "uri", label: clip(b.label, 40), uri: b.url } }));
  if (footerNote) footer.push(fx(footerNote, { size: "xxs", color: C.mute, align: "center" }));
  if (footer.length) bubble.footer = { type: "box", layout: "vertical", paddingAll: "12px", spacing: "sm", contents: footer };
  return { type: "flex", altText: clip(altText || title, 380), contents: bubble };
}

// ── 19:00 สรุปห้องพักวันพรุ่งนี้ (ส่งกลุ่มแม่บ้าน) ──
// รายการ item = { room, name, meta, note }
function buildMaidPlanFlex({ checkIns, checkOuts, stayOvers, weeklyCleans, weeklyExtras, meterTasks, weeklySkipped, weeklyWindow, dateLabel }) {
  stayOvers = stayOvers || [];
  weeklyCleans = weeklyCleans || [];
  weeklyExtras = weeklyExtras || [];
  meterTasks = meterTasks || [];
  weeklySkipped = weeklySkipped || [];
  const rows = [fxRow("เช็คอิน", checkIns.length + " ห้อง"), fxRow("เช็คเอาท์", checkOuts.length + " ห้อง")];
  if (stayOvers.length) rows.push(fxRow("ต่อพักห้องเดิม", stayOvers.length + " ห้อง"));
  if (weeklyCleans.length) rows.push(fxRow("ทำความสะอาดประจำสัปดาห์", weeklyCleans.length + " ห้อง"));
  if (weeklyExtras.length) rows.push(fxRow("งานพิเศษตามคำขอ", weeklyExtras.length + " ห้อง"));
  const meterCount = [...checkIns, ...checkOuts, ...stayOvers].filter((i) => i.task).length + meterTasks.length;
  if (meterCount) rows.push(fxRow("จดมิเตอร์ไฟ", meterCount + " ห้อง"));
  const blocks = [];
  if (checkIns.length) blocks.push(fxGroup("🔑 เช็คอิน (" + checkIns.length + " ห้อง)", checkIns));
  if (checkOuts.length) blocks.push(fxGroup("🧹 เช็คเอาท์ (" + checkOuts.length + " ห้อง)", checkOuts));
  if (stayOvers.length) blocks.push(fxGroup("🔁 ต่อพักห้องเดิม — ไม่ต้องทำความสะอาดใหญ่", stayOvers));
  if (weeklyCleans.length) {
    blocks.push(fxGroup("🧺 ประจำสัปดาห์ บ่าย " + (weeklyWindow || "13:00–17:00") + " (" + weeklyCleans.length + " ห้อง)", weeklyCleans));
    blocks.push(fxCallout("ผ้าปู / ผ้าเช็ดตัว", "เปลี่ยนเฉพาะห้องที่มีป้าย 🧺 เปลี่ยนผ้า — ห้องอื่นทำความสะอาดอย่างเดียว", C.amberBg, C.amberTx));
  }
  if (meterTasks.length) blocks.push(fxGroup("🔌 จดมิเตอร์ไฟ (" + meterTasks.length + " ห้อง)", meterTasks));
  if (weeklyExtras.length) blocks.push(fxGroup("🧽 งานพิเศษตามคำขอ (" + weeklyExtras.length + " ห้อง)", weeklyExtras));
  if (meterCount) blocks.push(fxCallout("🔌 งานจดมิเตอร์ไฟ", "บันทึกเลขที่ dashboard › เมนู แม่บ้าน › แท็บ ค่าไฟ (ถ่ายรูปมิเตอร์เก็บไว้ด้วย)", C.amberBg, C.amberTx));
  if (weeklySkipped.length) blocks.push(fxGroup("⏭ ข้ามรอบ — ไม่ต้องเข้าห้อง", weeklySkipped));
  const alt = "รายการห้องพักวันพรุ่งนี้: เช็คอิน " + checkIns.length + " ห้อง, เช็คเอาท์ " + checkOuts.length + " ห้อง" + (stayOvers.length ? ", ต่อพัก " + stayOvers.length + " ห้อง" : "") + (weeklyCleans.length ? ", ทำความสะอาดประจำสัปดาห์ " + weeklyCleans.length + " ห้อง" : "") + (weeklyExtras.length ? ", งานพิเศษ " + weeklyExtras.length + " ห้อง" : "") + (meterCount ? ", จดมิเตอร์ " + meterCount + " ห้อง" : "");
  return fxBubble({ title: "🏨 รายการห้องพักวันพรุ่งนี้", sub: dateLabel, rows, blocks, altText: alt, footerNote: "ส่งอัตโนมัติโดยระบบโรงแรม" });
}

// ── การ์ดเหตุการณ์ (ยกเลิก / Checkout / ย้ายห้อง / จองใหม่ ฯลฯ) ──
// info = [[ป้าย, ค่า], ...] (ค่าว่างจะถูกข้าม)
function buildEventFlex({ title, sub, info, note, callout, altText, footerNote }) {
  const rows = (info || []).filter((p) => p && p[1] != null && String(p[1]).trim() !== "").map((p) => fxInfo(p[0], p[1]));
  const callouts = [];
  if (callout) callouts.push(fxCallout(callout.title, callout.body, callout.bg, callout.fg));
  if (note) callouts.push(fxCallout("📝 โน้ต", note, C.amberBg, C.amberTx));
  return fxBubble({ title, sub, rows, callouts, altText: altText || title, footerNote });
}

// ── รายงานตรวจห้องหลัง Checkout (จากฟอร์ม checkout-checklist) ──
const STATUS = {
  normal: ["✅ ปกติ", "green"], clean: ["🧹 Clean เพิ่ม", "amber"], minor: ["⚠️ เสียหายเล็กน้อย", "amber"],
  major: ["🔴 เสียหายหนัก", "red"], block: ["🚫 Block ห้อง", "red"],
};
const TONES = { green: [C.greenBg, C.greenTx], amber: [C.amberBg, C.amberTx], red: [C.redBg, C.redTx] };
const bullets = (arr) => arr.map((x) => "• " + x).join("\n");
function buildCheckoutReportFlex(d) {
  const [stLabel, stTone] = STATUS[d.roomStatus] || [d.roomStatus || "-", "amber"];
  const [bg, fg] = TONES[stTone];
  const callouts = [];
  if (d.issues.length) callouts.push(fxCallout("⚠️ รายการผิดปกติ", bullets(d.issues), C.amberBg, C.amberTx));
  if (d.damages.length) callouts.push(fxCallout("🔴 Damage", bullets(d.damages), C.redBg, C.redTx));
  if (d.repairs.length) callouts.push(fxCallout("🔧 งานซ่อม", bullets(d.repairs), C.amberBg, C.amberTx));
  if (d.extraNote) callouts.push(fxCallout("📝 หมายเหตุ", d.extraNote, C.amberBg, C.amberTx));
  const info = [["ห้อง", d.roomNum], ["แขก", d.guestName], ["ผู้ตรวจ", d.inspector], ["OTA", d.ota], ["พร้อมขาย", d.ready],
    ["Late CO", d.lateCheckout && d.lateCheckout !== "ไม่มี" ? d.lateCheckout : ""],
    ["ค่าไฟ", d.elecTotal > 0 ? d.elecUnit.toFixed(1) + " unit = " + d.elecTotal.toLocaleString("en-US") + "฿" : ""],
    ["Charge", d.chargeAmount ? d.chargeAmount.toLocaleString("en-US") + "฿" + (d.chargeNote ? " — " + d.chargeNote : "") : ""]]
    .filter((p) => p[1] != null && String(p[1]).trim() !== "");
  const rows = [fxCallout(stLabel, null, bg, fg), ...info.map((p) => fxInfo(p[0], p[1]))];
  const buttons = d.driveLinks.slice(0, 8).map((l) => ({ label: "📸 " + l.label, url: l.url }));
  return fxBubble({
    title: "🏨 รายงานตรวจห้อง Checkout", sub: d.checkDate + " " + d.checkTime, rows, callouts, buttons,
    footerNote: d.uid, altText: "รายงานตรวจห้อง Checkout ห้อง " + d.roomNum + " — " + stLabel + (d.guestName ? " (" + d.guestName + ")" : ""),
  });
}

const stripEmoji = (s) => String(s == null ? "" : s).replace(/^[^\p{L}\p{N}]+/u, "").trim(); // ตัดอีโมจินำหน้า (guestsLine → "2 ท่าน")

module.exports = { C, useCards, clip, fx, fxRow, fxInfo, fxCallout, fxSection, fxRoomItem, fxGroup, fxBubble, buildMaidPlanFlex, buildEventFlex, buildCheckoutReportFlex, stripEmoji };
