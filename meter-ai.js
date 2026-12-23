// meter-ai.js — ให้ Claude อ่านเลขจากรูปมิเตอร์ไฟ เพื่อ "เติมในช่องกรอก" ให้คนตรวจก่อนบันทึก (ไม่บันทึกเอง)
// ENV: ANTHROPIC_API_KEY (ไม่ตั้ง = ปิด) · METER_AI_MODEL (ค่าเริ่มต้น claude-haiku-5-5) · METER_AI_TIMEOUT_MS (20000)
const fetch = require("node-fetch");
const { parseJsonLoose } = require("./slip-ai");

const PROMPT = `อ่านเลขหน่วยสะสม (kWh) จากรูปมิเตอร์ไฟนี้ ตอบเป็น JSON เท่านั้น:
{"reading": "ตัวเลขจำนวนเต็มเป็นข้อความ"|null, "confidence": "high"|"medium"|"low"}
กติกา: ไม่เอาหลักทศนิยม (หลักสีแดง/อยู่ในกรอบแยก/หลังจุด) · ไม่เอาเลขเครื่อง รุ่น หรือแรงดัน · ไม่เอาวันที่เวลาที่ประทับมุมรูป
ถ้าไม่ใช่รูปมิเตอร์หรืออ่านหลักใดไม่ออก ให้ reading เป็น null อย่าเดา`;

function normalizeMeter(raw) {
  const s = raw && raw.reading != null ? String(raw.reading).replace(/[,\s]/g, "") : "";
  const value = /^\d{1,7}$/.test(s) ? Number(s) : null;
  const confidence = raw && ["high", "medium", "low"].includes(raw.confidence) ? raw.confidence : "low";
  return { value, confidence };
}

async function readMeter(base64Image) {
  if (!process.env.ANTHROPIC_API_KEY) return { value: null, confidence: "low", reason: "ai_off" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.METER_AI_TIMEOUT_MS) || 20000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: process.env.METER_AI_MODEL || "claude-haiku-5-5",
        max_tokens: 1500,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64Image } },
          { type: "text", text: PROMPT },
        ] }],
      }),
    });
    if (!res.ok) { console.warn(`[meter-ai] API ${res.status}`); return { value: null, confidence: "low", reason: "api_error" }; }
    const data = await res.json();
    return normalizeMeter(parseJsonLoose((data.content || []).find((b) => b.type === "text")?.text));
  } catch (e) {
    console.warn("[meter-ai] failed:", e.name === "AbortError" ? "timeout" : e.message);
    return { value: null, confidence: "low", reason: "api_error" };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readMeter, normalizeMeter };
