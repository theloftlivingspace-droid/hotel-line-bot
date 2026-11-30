// slip-ai.js — ให้ Claude อ่านสลิปโอนเงินแล้วเติมข้อมูลลง payment เพื่อช่วยแอดมินตรวจ
//
// หลักการ:
//  - ไม่ตอบผู้เช่าอัตโนมัติ และไม่เปลี่ยน status (ยัง pending_review ให้แอดมินยืนยันเอง)
//  - ล้มเหลวทุกกรณี (ไม่มี key / timeout / อ่าน JSON ไม่ได้) = คืนค่าเดิม ไม่ทำให้การรับสลิปพัง
//  - ตัดสินยอดตรง/ไม่ตรงและสลิปซ้ำด้วยโค้ด ไม่ให้ AI ตัดสิน
//  - ไม่ log ข้อมูลในสลิป (ชื่อ/เลขบัญชี) — log เฉพาะ flag
//
// ENV:
//   ANTHROPIC_API_KEY  (ไม่ตั้ง = ปิดฟีเจอร์)
//   SLIP_AI_MODEL      (ค่าเริ่มต้น claude-haiku-5-5)
//   SLIP_AI_ENABLED    (ตั้งเป็น "0" เพื่อปิด)
//   SLIP_AI_TIMEOUT_MS (ค่าเริ่มต้น 15000)

const fetch = require("node-fetch");

const DEFAULT_MODEL = "claude-haiku-5-5";

const SYSTEM = `คุณคือผู้ช่วยอ่านสลิปโอนเงินธนาคารไทย
ตอบเป็น JSON เท่านั้น ห้ามมีข้อความอื่นหรือ markdown
ถ้าภาพไม่ใช่สลิปโอนเงิน ให้ isSlip เป็น false
ถ้าอ่านค่าใดไม่ชัดเจน ให้ใส่ null อย่าเดา`;

const PROMPT = `อ่านสลิปนี้แล้วตอบตาม schema นี้เท่านั้น:
{
  "isSlip": boolean,
  "amount": number|null,
  "date": "YYYY-MM-DD"|null,
  "time": "HH:MM"|null,
  "bankName": string|null,
  "toAccountLast4": string|null,
  "refNo": string|null,
  "confidence": "high"|"medium"|"low"
}
หมายเหตุ: amount เป็นตัวเลขล้วน (ไม่มีคอมมา), ปี พ.ศ. ให้แปลงเป็น ค.ศ., confidence ต่ำถ้าภาพเบลอ/ตัดขอบ/อ่านตัวเลขไม่แน่ใจ`;

// ─── pure helpers (มี test) ────────────────────────────────────────────────
function detectMediaType(base64) {
  if (typeof base64 !== "string") return "image/jpeg";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("UklGR")) return "image/webp";
  return "image/jpeg";
}

function parseJsonLoose(text) {
  if (typeof text !== "string") return null;
  const cleaned = text.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v.replace(/[,\s฿บาท]/g, ""));
    return Number.isFinite(n) && v.trim() !== "" ? n : null;
  }
  return null;
}

// YYYY-MM-DD ; ถ้าปีเป็น พ.ศ. (>2400) แปลงเป็น ค.ศ. ; รูปแบบอื่น = null
function normalizeDate(v) {
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  let y = Number(m[1]);
  if (y > 2400) y -= 543;
  return `${y}-${m[2]}-${m[3]}`;
}

function normalizeSlip(raw) {
  if (!raw || typeof raw !== "object") return null;
  const confidence = ["high", "medium", "low"].includes(raw.confidence) ? raw.confidence : "low";
  const refNo = typeof raw.refNo === "string" && raw.refNo.trim() ? raw.refNo.trim() : null;
  return {
    isSlip: raw.isSlip === true,
    amount: toNumber(raw.amount),
    date: normalizeDate(raw.date),
    time: typeof raw.time === "string" ? raw.time : null,
    bankName: typeof raw.bankName === "string" && raw.bankName.trim() ? raw.bankName.trim() : null,
    refNo,
    confidence,
  };
}

// ค่าปรับเดียวกับหน้า Billing Console: หลังวันที่ 7 ของเดือน วันละ 100 บาท (ใช้วันตามเวลาไทย)
function lateFee(receivedAt) {
  const day = parseInt(new Date(receivedAt).toLocaleString("en-US", { timeZone: "Asia/Bangkok", day: "numeric" }), 10);
  const overdue = day > 7 ? day - 7 : 0;
  return overdue * 100;
}

// คืน { amountMatch, flags[] } — flags: not_slip | low_confidence | amount_unreadable | amount_mismatch | duplicate_ref
function evaluateSlip(slip, { expectedAmount, receivedAt }, seenRefs) {
  const flags = [];
  if (!slip.isSlip) flags.push("not_slip");
  if (slip.confidence === "low") flags.push("low_confidence");
  let amountMatch = false;
  if (slip.amount == null) {
    flags.push("amount_unreadable");
  } else {
    const base = Number(expectedAmount) || 0;
    const withFee = base + lateFee(receivedAt);
    amountMatch = Math.abs(slip.amount - base) < 1 || Math.abs(slip.amount - withFee) < 1;
    if (!amountMatch) flags.push("amount_mismatch");
  }
  if (slip.refNo && seenRefs && seenRefs.has(slip.refNo)) flags.push("duplicate_ref");
  // ถ้าไม่ใช่สลิปหรืออ่านไม่ชัด ไม่ถือว่า "ยอดตรง" เพื่อไม่ให้แอดมินเชื่อผิด
  if (flags.includes("not_slip") || flags.includes("low_confidence")) amountMatch = false;
  return { amountMatch, flags };
}

const FLAG_TEXT = {
  not_slip: "ไม่ใช่สลิปโอนเงิน",
  low_confidence: "อ่านไม่ชัด ตรวจเอง",
  amount_unreadable: "อ่านยอดไม่ได้",
  amount_mismatch: "ยอดไม่ตรง",
  duplicate_ref: "เลขอ้างอิงซ้ำ (สลิปซ้ำ?)",
};

function buildNote(slip, ev) {
  if (!ev.flags.length) {
    return `AI: ยอดตรง ${slip.amount.toLocaleString("th-TH")} บาท`;
  }
  const amt = slip.amount != null ? ` (${slip.amount.toLocaleString("th-TH")} บาท)` : "";
  return `⚠️ ${ev.flags.map((f) => FLAG_TEXT[f]).join(", ")}${amt}`;
}

// ─── เรียก API ─────────────────────────────────────────────────────────────
async function extractSlip(base64Image) {
  const timeoutMs = Number(process.env.SLIP_AI_TIMEOUT_MS) || 15000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: process.env.SLIP_AI_MODEL || DEFAULT_MODEL,
        max_tokens: 1500,
        system: SYSTEM,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: detectMediaType(base64Image), data: base64Image } },
            { type: "text", text: PROMPT },
          ],
        }],
      }),
    });
    if (!res.ok) { console.warn(`[slip-ai] API ${res.status}`); return null; }
    const data = await res.json();
    const text = (data.content || []).find((b) => b.type === "text")?.text;
    const slip = normalizeSlip(parseJsonLoose(text));
    if (!slip) {
      const blocks = (data.content || []).map((b) => b.type).join(",") || "none";
      console.warn(`[slip-ai] parse failed stop_reason=${data.stop_reason} blocks=${blocks}`);
    }
    return slip;
  } catch (e) {
    console.warn("[slip-ai] extract failed:", e.name === "AbortError" ? "timeout" : e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// เติมผลลง payment (mutate) — ไม่ throw, ไม่แตะ status ; deps.extract ไว้ให้ test ฉีด mock
async function applySlipAI(payment, base64Image, existingPayments, deps = {}) {
  try {
    if (process.env.SLIP_AI_ENABLED === "0") { console.log("[slip-ai] skipped: disabled (SLIP_AI_ENABLED=0)"); return payment; }
    const extract = deps.extract || (process.env.ANTHROPIC_API_KEY ? extractSlip : null);
    if (!extract) { console.warn("[slip-ai] skipped: ANTHROPIC_API_KEY not set"); return payment; }
    if (!base64Image) { console.warn("[slip-ai] skipped: no image"); return payment; }

    const slip = await extract(base64Image);
    if (!slip) { console.warn(`[slip-ai] id=${payment.id} no result (see previous [slip-ai] line)`); return payment; }

    const seenRefs = new Set((existingPayments || []).map((p) => p.refNo).filter(Boolean));
    const ev = evaluateSlip(slip, { expectedAmount: payment.expectedAmount, receivedAt: payment.receivedAt }, seenRefs);

    payment.slipAmount = slip.amount;
    payment.bankName = slip.bankName;
    payment.date = slip.date ? `${slip.date}${slip.time ? " " + slip.time : ""}` : null;
    payment.refNo = slip.refNo;
    payment.amountMatch = ev.amountMatch;
    payment.aiConfidence = slip.confidence;
    payment.aiFlags = ev.flags;
    payment.aiNote = buildNote(slip, ev);
    console.log(`[slip-ai] id=${payment.id} flags=${ev.flags.join(",") || "none"} confidence=${slip.confidence}`);
  } catch (e) {
    console.warn("[slip-ai] apply failed:", e.message);
  }
  return payment;
}

module.exports = {
  applySlipAI, extractSlip, evaluateSlip, normalizeSlip, parseJsonLoose,
  normalizeDate, detectMediaType, lateFee, buildNote,
};
