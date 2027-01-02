// rent-receipt.js — เมื่อแอดมินกดยืนยันสลิปค่าเช่า ให้ GAS (loft-booking-invoice-todo) ออกใบเสร็จใน Apartmentery
//
// หลักการ:
//  - ปิดไว้ก่อน (RENT_RECEIPT_MODE=off) ; preview = ถามแต่ไม่ออกจริง ; create = ออกจริง
//    (create ต้องให้ฝั่ง GAS เปิด RENT_RECEIPT_ALLOW_CREATE=true ด้วย ไม่งั้น GAS จะทำแค่ preview)
//  - ไม่บล็อกการยืนยันสลิป และไม่ทำให้ยืนยันล้มเหลว: ทำหลังตอบแอดมินแล้ว ผลผิดพลาด = แจ้งแอดมินทาง LINE
//  - ออกอัตโนมัติเฉพาะสลิปที่ยอดตรง (amountMatch) และ AI ไม่ติดธง ; ที่เหลือแอดมินออกเอง
//  - ไม่ log ข้อมูลในสลิป / ลิงก์ใบแจ้งหนี้
//
// ENV: RENT_RECEIPT_MODE (off|preview|create, ค่าเริ่มต้น off)
//      RENT_RECEIPT_GAS_URL (URL web app ของโปรเจกต์ loft-booking-invoice-todo ลงท้าย /exec)
//      RENT_RECEIPT_SECRET (ตรงกับ Script Property ฝั่ง GAS)
//      RENT_RECEIPT_TIMEOUT_MS (ค่าเริ่มต้น 300000)
//      RENT_RECEIPT_STRICT (1 = ออกอัตโนมัติเฉพาะยอดตรง/AI ไม่ติดธง ; ค่าเริ่มต้น = แอดมินกดยืนยันก็ออกเลย)
//      RENT_RECEIPT_NOTIFY (problems = แจ้งเฉพาะที่มีปัญหา [ค่าเริ่มต้น] | all = แจ้งทุกครั้ง)

const { lateFee } = require("./slip-ai");

const MAX_ROOMS = 20;

function getMode(env) {
  const m = String((env && env.RENT_RECEIPT_MODE) || "off").trim().toLowerCase();
  return m === "preview" || m === "create" ? m : "off";
}

// ห้องของสลิป -> [{roomNumber, invoiceLink, amount}] ; missing = ห้องที่ไม่มีลิงก์ใบแจ้งหนี้
function selectRentRooms(paymentRoomNumber, roomsStore) {
  const wanted = String(paymentRoomNumber || "").split(",").map((s) => s.trim()).filter(Boolean);
  const all = Object.values(roomsStore || {});
  const rooms = [], missing = [];
  wanted.forEach((num) => {
    const r = all.find((x) => String(x.roomNumber) === num);
    if (r && r.invoiceLink && Number(r.amount) > 0) rooms.push({ roomNumber: num, invoiceLink: String(r.invoiceLink).trim(), amount: Number(r.amount) });
    else missing.push(num);
  });
  return { rooms, missing };
}

function bangkokDate(iso) {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }); // YYYY-MM-DD
}

// วันที่จ่าย: ใช้วันที่ในสลิปถ้าสมเหตุสมผล (ไม่เกินวันรับสลิป และไม่เก่ากว่า 40 วัน) ไม่งั้นใช้วันที่รับสลิป
function paidDateFor(payment) {
  const received = bangkokDate(payment.receivedAt || new Date().toISOString());
  const m = String(payment.date || "").match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m) return received;
  const d = new Date(m[1] + "T00:00:00Z").getTime(), r = new Date(received + "T00:00:00Z").getTime();
  if (Number.isNaN(d) || d > r || r - d > 40 * 86400000) return received;
  return m[1];
}

// วิธีจ่ายในใบเสร็จ: คีย์เองและไม่มีรูปสลิป = เงินสด (ตามที่ Nathan กำหนด) ที่เหลือ = โอน
function paymentMethodFor(payment) {
  return payment && payment.manualEntry && payment.hasSlipImage !== true ? "cash" : "transfer";
}

// หมายเหตุบนใบเสร็จ = ยอดค่าปรับ (แทนข้อความมาตรฐานของสาขา) ; ไม่มีค่าปรับ = ว่าง
// ค่าปรับคิดต่อสลิป (ไม่ใช่ต่อห้อง) จึงใส่เฉพาะใบเสร็จของห้องแรก
function feeNoteFor(payment, roomsStore) {
  const fee = lateFee(payment.receivedAt || new Date().toISOString());
  if (!fee) return "";
  return `ค่าปรับชำระล่าช้า ${fee / 100} วัน × 100 = ${fee.toLocaleString("th-TH")} บาท`;
}

// ควรขอออกใบเสร็จอัตโนมัติไหม -> {ok, reason}
// โหมดเข้มงวด (ไม่บังคับ): RENT_RECEIPT_STRICT=1 -> ต้องยอดสลิปตรง/AI ไม่ติดธง/ยอดที่คีย์เท่าค่าเช่า จึงออกอัตโนมัติ
// ค่าเริ่มต้น = แอดมินกดยืนยันก็ออกใบเสร็จเลย (ผู้เช่าบางราย เช่น บริษัท Loft ถูกหักภาษี ณ ที่จ่าย 5% ของค่าเช่า ยอดโอนจึงน้อยกว่า invoice)
function isStrict(env) {
  return ["1", "true", "yes"].includes(String((env && env.RENT_RECEIPT_STRICT) || "").trim().toLowerCase());
}

function shouldRequestReceipt(payment, env) {
  if (getMode(env) === "off") return { ok: false, reason: "mode_off" };
  if (!env.RENT_RECEIPT_GAS_URL || !env.RENT_RECEIPT_SECRET) return { ok: false, reason: "not_configured" };
  if (!payment || payment.status !== "confirmed") return { ok: false, reason: "not_confirmed" };
  if (payment.receipt) return { ok: false, reason: "already_requested" };
  if (isStrict(env)) {
    if (payment.amountMatch !== true || payment.slipAmount == null) return { ok: false, reason: "amount_not_verified" };
    if (Array.isArray(payment.aiFlags) && payment.aiFlags.length) return { ok: false, reason: "ai_flags:" + payment.aiFlags.join(",") };
  }
  return { ok: true };
}

// ยอดที่แอดมินคีย์เอง ต้องเท่าผลรวมค่าเช่าของห้องในคอนโซล (หรือรวมค่าปรับของวันนั้น) ไม่งั้นไม่ออกอัตโนมัติ
function manualAmountCheck(payment, roomsStore) {
  const wanted = String(payment.roomNumber || "").split(",").map((x) => x.trim()).filter(Boolean);
  const all = Object.values(roomsStore || {});
  let sum = 0;
  for (const num of wanted) {
    const r = all.find((x) => String(x.roomNumber) === num);
    if (!r || !(Number(r.amount) > 0)) return { ok: false, reason: `ไม่พบยอดค่าเช่าของห้อง ${num} ในคอนโซล` };
    sum += Number(r.amount);
  }
  const fee = lateFee(payment.receivedAt || new Date().toISOString());
  const slip = Number(payment.slipAmount);
  if (Math.abs(slip - sum) < 1 || Math.abs(slip - (sum + fee)) < 1) return { ok: true, sum, fee };
  return { ok: false, reason: `ยอดที่คีย์ (${slip.toLocaleString("th-TH")}) ไม่ตรงกับค่าเช่ารวมของห้อง (${sum.toLocaleString("th-TH")}${fee ? ` หรือรวมค่าปรับ ${(sum + fee).toLocaleString("th-TH")}` : ""})` };
}

const SKIP_TEXT = {
  mode_off: null, not_configured: null, not_confirmed: null, already_requested: null,
  amount_not_verified: "ยอดสลิปยังไม่ได้ตรวจว่าตรง",
};

function formatSummary(mode, payment, outcome, missing) {
  const tag = mode === "create" ? "ออกจริง" : "ทดสอบ ยังไม่ออกจริง";
  const head = `🧾 ใบเสร็จ Apartmentery (${tag}${paymentMethodFor(payment) === "cash" ? " · เงินสด" : ""})\n🏠 ห้อง ${payment.roomNumber}`;
  if (outcome.error) return `${head}\n⚠️ ทำไม่สำเร็จ: ${outcome.error}\nกรุณาออกใบเสร็จเองใน Apartmentery`;
  const lines = (outcome.results || []).map((r) => {
    if (r.status === "created") return `✅ ${r.roomNumber} ออกใบเสร็จแล้ว`;
    if (r.status === "would_create") return `🔎 ${r.roomNumber} ออกได้ (ยังไม่ออกจริง)`;
    return `⚠️ ${r.roomNumber} ${r.status === "error" ? "ผิดพลาด" : "ข้าม"}: ${r.reason || "-"}`;
  });
  (missing || []).forEach((n) => lines.push(`⚠️ ${n} ข้าม: ไม่มีลิงก์ใบแจ้งหนี้ในคอนโซล`));
  const todo = lines.some((l) => l.startsWith("⚠️"));
  return `${head}\n${lines.join("\n")}${todo ? "\n\nห้องที่ติด ⚠️ ต้องออกใบเสร็จเองใน Apartmentery" : ""}`;
}

async function callGas(env, body, fetchImpl) {
  const timeoutMs = Number(env.RENT_RECEIPT_TIMEOUT_MS) || 300000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(env.RENT_RECEIPT_GAS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "follow",
      signal: controller.signal,
    });
    const text = await resp.text();
    if (resp.status !== 200) return { error: `GAS http ${resp.status}` };
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return { error: "GAS ตอบกลับที่อ่านไม่ได้" }; }
    if (!parsed || parsed.ok !== true) return { error: `GAS: ${(parsed && parsed.error) || "unknown"}` };
    return { mode: parsed.mode, note: parsed.note, results: parsed.results || [] };
  } catch (e) {
    return { error: e.name === "AbortError" ? "timeout" : e.message };
  } finally {
    clearTimeout(timer);
  }
}

// deps: { loadPayments, savePayments, loadRooms, linePush, adminUser, fetch, env }
async function handleConfirmedPayment(paymentId, deps) {
  const { env } = deps;
  const payments = await deps.loadPayments();
  const payment = payments.find((p) => p.id === paymentId);
  const gate = shouldRequestReceipt(payment, env);
  if (!gate.ok) {
    if (payment && SKIP_TEXT[gate.reason] !== undefined && SKIP_TEXT[gate.reason] && getMode(env) !== "off") {
      await deps.linePush(deps.adminUser, [{ type: "text", text: `🧾 ไม่ออกใบเสร็จอัตโนมัติ ห้อง ${payment.roomNumber}\n${SKIP_TEXT[gate.reason]} กรุณาออกเองใน Apartmentery` }]).catch(() => {});
    } else if (payment && gate.reason.startsWith("ai_flags") && getMode(env) !== "off") {
      await deps.linePush(deps.adminUser, [{ type: "text", text: `🧾 ไม่ออกใบเสร็จอัตโนมัติ ห้อง ${payment.roomNumber}\nAI พบสิ่งผิดปกติในสลิป (${gate.reason.slice(9)}) กรุณาออกเองใน Apartmentery` }]).catch(() => {});
    }
    return { skipped: gate.reason };
  }

  const mode = getMode(env);
  const roomsStore = await deps.loadRooms();
  if (payment.manualEntry && isStrict(env)) {
    const chk = manualAmountCheck(payment, roomsStore);
    if (!chk.ok) {
      await deps.linePush(deps.adminUser, [{ type: "text", text: `🧾 ไม่ออกใบเสร็จอัตโนมัติ ห้อง ${payment.roomNumber}\n${chk.reason}\nกรุณาตรวจยอด หรือออกเองใน Apartmentery` }]).catch(() => {});
      return { skipped: "manual_amount" };
    }
  }
  const { rooms, missing } = selectRentRooms(payment.roomNumber, roomsStore);
  const feeNote = feeNoteFor(payment, roomsStore);
  rooms.forEach((r, i) => { r.note = i === 0 ? feeNote : ""; });
  let outcome;
  if (!rooms.length) outcome = { results: [] };
  else if (rooms.length > MAX_ROOMS) outcome = { error: `เกิน ${MAX_ROOMS} ห้องต่อสลิป` };
  else outcome = await callGas(env, { action: "rentReceipt", secret: env.RENT_RECEIPT_SECRET, mode, paymentId: payment.id, paidDate: paidDateFor(payment), method: paymentMethodFor(payment), rooms }, deps.fetch);

  // บันทึกผลลง payment (โหลดใหม่ กันชนกับการแก้ไขอื่นระหว่างรอ GAS)
  try {
    const fresh = await deps.loadPayments();
    const i = fresh.findIndex((p) => p.id === paymentId);
    if (i !== -1) {
      fresh[i].receipt = { mode, at: new Date().toISOString(), error: outcome.error || null, results: (outcome.results || []).map((r) => ({ roomNumber: r.roomNumber, status: r.status, reason: r.reason || null, receiptId: r.receiptId || null })), missing };
      await deps.savePayments(fresh);
    }
  } catch (e) { console.warn("[rent-receipt] save result failed:", e.message); }

  console.log(`[rent-receipt] id=${paymentId} mode=${mode} ` + (outcome.error ? `error=${outcome.error}` : (outcome.results || []).map((r) => `${r.roomNumber}:${r.status}`).join(" ")));
  // แจ้งแอดมินเฉพาะเมื่อมีปัญหา (ข้าม/ผิดพลาด/ไม่มีลิงก์) ; สำเร็จเงียบ ดูผลได้ใน payment.receipt และ log
  // ตั้ง RENT_RECEIPT_NOTIFY=all ถ้าอยากให้แจ้งทุกครั้ง (เช่น ช่วงทดสอบ preview)
  const results = outcome.results || [];
  const hasProblem = !!outcome.error || !results.length || (missing || []).length > 0 ||
    results.some((r) => r.status !== "created" && r.status !== "would_create");
  const notifyAll = String(env.RENT_RECEIPT_NOTIFY || "").trim().toLowerCase() === "all";
  if (hasProblem || notifyAll) {
    await deps.linePush(deps.adminUser, [{ type: "text", text: formatSummary(mode, payment, outcome, missing) }]).catch(() => {});
  }
  return outcome;
}

module.exports = { isStrict, feeNoteFor, paymentMethodFor, getMode, selectRentRooms, paidDateFor, shouldRequestReceipt, manualAmountCheck, formatSummary, handleConfirmedPayment };
