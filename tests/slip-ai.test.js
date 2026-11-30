const assert = require("assert");
const S = require("../slip-ai.js");

(async () => {
  // ── parse / normalize ──
  assert.deepStrictEqual(S.parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(S.parseJsonLoose('ผลลัพธ์: {"a":2} เรียบร้อย'), { a: 2 });
  assert.strictEqual(S.parseJsonLoose("ไม่มี json"), null);
  assert.strictEqual(S.parseJsonLoose(undefined), null);

  assert.strictEqual(S.normalizeDate("2569-11-05"), "2026-11-05"); // พ.ศ. → ค.ศ.
  assert.strictEqual(S.normalizeDate("2026-11-05"), "2026-11-05");
  assert.strictEqual(S.normalizeDate("5/11/2569"), null);

  assert.strictEqual(S.detectMediaType("iVBORw0KGgo"), "image/png");
  assert.strictEqual(S.detectMediaType("/9j/4AAQ"), "image/jpeg");

  const n = S.normalizeSlip({ isSlip: true, amount: "4,500.00", date: "2569-11-05", refNo: " 123 ", confidence: "high" });
  assert.strictEqual(n.amount, 4500);
  assert.strictEqual(n.date, "2026-11-05");
  assert.strictEqual(n.refNo, "123");
  assert.strictEqual(S.normalizeSlip({ isSlip: true, confidence: "weird" }).confidence, "low"); // ค่าแปลก = low
  assert.strictEqual(S.normalizeSlip(null), null);

  // ── lateFee: ตามหน้า Billing Console (หลังวันที่ 7 วันละ 100) ──
  assert.strictEqual(S.lateFee("2026-11-05T05:00:00Z"), 0);
  assert.strictEqual(S.lateFee("2026-11-10T05:00:00Z"), 300);

  // ── evaluateSlip ──
  const ok = { isSlip: true, amount: 4500, refNo: "R1", confidence: "high" };
  const ctx = { expectedAmount: 4500, receivedAt: "2026-11-05T05:00:00Z" };
  assert.deepStrictEqual(S.evaluateSlip(ok, ctx, new Set()), { amountMatch: true, flags: [] });
  assert.deepStrictEqual(S.evaluateSlip({ ...ok, amount: 4000 }, ctx, new Set()), { amountMatch: false, flags: ["amount_mismatch"] });
  assert.deepStrictEqual(S.evaluateSlip({ ...ok, amount: null }, ctx, new Set()).flags, ["amount_unreadable"]);
  assert.ok(S.evaluateSlip(ok, ctx, new Set(["R1"])).flags.includes("duplicate_ref"));
  // ยอดรวมค่าปรับถือว่าตรง
  assert.strictEqual(S.evaluateSlip({ ...ok, amount: 4800 }, { expectedAmount: 4500, receivedAt: "2026-11-10T05:00:00Z" }, new Set()).amountMatch, true);
  // ไม่ใช่สลิป / อ่านไม่ชัด → ห้ามขึ้น "ยอดตรง" แม้ตัวเลขบังเอิญเท่ากัน
  const bad = S.evaluateSlip({ ...ok, isSlip: false }, ctx, new Set());
  assert.strictEqual(bad.amountMatch, false);
  assert.ok(bad.flags.includes("not_slip"));
  const low = S.evaluateSlip({ ...ok, confidence: "low" }, ctx, new Set());
  assert.strictEqual(low.amountMatch, false);
  assert.ok(low.flags.includes("low_confidence"));

  // ── applySlipAI (mock extractor) ──
  const mk = () => ({ id: "1", expectedAmount: 4500, receivedAt: "2026-11-05T05:00:00Z", slipAmount: null, amountMatch: false, bankName: null, date: null, status: "pending_review" });

  const p1 = mk();
  await S.applySlipAI(p1, "AAAA", [], { extract: async () => ({ isSlip: true, amount: 4500, date: "2026-11-05", time: "09:30", bankName: "SCB", refNo: "R9", confidence: "high" }) });
  assert.strictEqual(p1.slipAmount, 4500);
  assert.strictEqual(p1.amountMatch, true);
  assert.strictEqual(p1.bankName, "SCB");
  assert.strictEqual(p1.date, "2026-11-05 09:30");
  assert.strictEqual(p1.refNo, "R9");
  assert.strictEqual(p1.status, "pending_review"); // ต้องไม่เปลี่ยน status
  assert.ok(p1.aiNote.startsWith("AI: ยอดตรง"));

  // สลิปซ้ำ (refNo ซ้ำกับรายการเดิม)
  const p2 = mk();
  await S.applySlipAI(p2, "AAAA", [{ refNo: "R9" }], { extract: async () => ({ isSlip: true, amount: 4500, refNo: "R9", confidence: "high" }) });
  assert.ok(p2.aiFlags.includes("duplicate_ref"));
  assert.ok(p2.aiNote.includes("ซ้ำ"));

  // extractor คืน null → payment ไม่ถูกแตะ
  const p3 = mk();
  await S.applySlipAI(p3, "AAAA", [], { extract: async () => null });
  assert.deepStrictEqual(p3, mk());

  // extractor throw → ไม่ throw ออกมา และ payment ไม่ถูกแตะ
  const p4 = mk();
  await S.applySlipAI(p4, "AAAA", [], { extract: async () => { throw new Error("boom"); } });
  assert.deepStrictEqual(p4, mk());

  // ไม่มี key และไม่มี extractor → ข้าม
  const saved = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  const p5 = mk();
  await S.applySlipAI(p5, "AAAA", []);
  assert.deepStrictEqual(p5, mk());
  if (saved) process.env.ANTHROPIC_API_KEY = saved;

  // ปิดด้วย SLIP_AI_ENABLED=0
  process.env.SLIP_AI_ENABLED = "0";
  const p6 = mk();
  await S.applySlipAI(p6, "AAAA", [], { extract: async () => ({ isSlip: true, amount: 4500, confidence: "high" }) });
  assert.deepStrictEqual(p6, mk());
  delete process.env.SLIP_AI_ENABLED;

  console.log("slip-ai tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
