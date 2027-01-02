const assert = require("assert");
const R = require("../rent-receipt.js");

const ENV = { RENT_RECEIPT_MODE: "preview", RENT_RECEIPT_GAS_URL: "https://script.google.com/macros/s/X/exec", RENT_RECEIPT_SECRET: "s3cret" };
const roomsStore = {
  a: { roomNumber: "310", amount: 4272, invoiceLink: "https://aprty.co/i/AAA" },
  b: { roomNumber: "408", amount: 2480, invoiceLink: "" },
  c: { roomNumber: "103", amount: 3500, invoiceLink: " https://aprty.co/i/CCC " },
};
const pay = (o = {}) => ({ id: "1", roomNumber: "310", status: "confirmed", amountMatch: true, slipAmount: 4272, receivedAt: "2026-12-05T05:00:00Z", date: "2026-12-05 09:30", ...o });

(async () => {
  // mode
  assert.strictEqual(R.getMode({}), "off");
  assert.strictEqual(R.getMode({ RENT_RECEIPT_MODE: "CREATE " }), "create");
  assert.strictEqual(R.getMode({ RENT_RECEIPT_MODE: "yes" }), "off");

  // selectRentRooms
  const sel = R.selectRentRooms("310, 408, 103, 999", roomsStore);
  assert.deepStrictEqual(sel.rooms.map((r) => r.roomNumber), ["310", "103"]);
  assert.strictEqual(sel.rooms[1].invoiceLink, "https://aprty.co/i/CCC");
  assert.deepStrictEqual(sel.missing, ["408", "999"]);

  // paidDateFor
  assert.strictEqual(R.paidDateFor(pay()), "2026-12-05");
  assert.strictEqual(R.paidDateFor(pay({ date: "2026-12-06 10:00" })), "2026-12-05"); // อนาคต -> ใช้วันรับสลิป
  assert.strictEqual(R.paidDateFor(pay({ date: "2026-10-01" })), "2026-12-05"); // เก่าเกิน 40 วัน
  assert.strictEqual(R.paidDateFor(pay({ date: null })), "2026-12-05");
  assert.strictEqual(R.paidDateFor(pay({ receivedAt: "2026-12-05T18:00:00Z", date: null })), "2026-12-06"); // เวลาไทย

  // gate
  assert.deepStrictEqual({ ...R.shouldRequestReceipt(pay(), ENV) }, { ok: true });
  assert.strictEqual(R.shouldRequestReceipt(pay(), { ...ENV, RENT_RECEIPT_MODE: "off" }).reason, "mode_off");
  assert.strictEqual(R.shouldRequestReceipt(pay(), { RENT_RECEIPT_MODE: "preview" }).reason, "not_configured");
  assert.strictEqual(R.shouldRequestReceipt(pay({ status: "pending_review" }), ENV).reason, "not_confirmed");
  assert.deepStrictEqual({ ...R.shouldRequestReceipt(pay({ manualEntry: true }), ENV) }, { ok: true }); // คีย์เอง ไม่ต้องมีรูปสลิป
  assert.strictEqual(R.shouldRequestReceipt(pay({ receipt: {} }), ENV).reason, "already_requested");
  // ค่าเริ่มต้น: แอดมินกดยืนยัน = ออกเลย แม้ยอดสลิปไม่ตรง (เช่น หัก ณ ที่จ่าย) หรือ AI ติดธง
  assert.strictEqual(R.shouldRequestReceipt(pay({ amountMatch: false }), ENV).ok, true);
  assert.strictEqual(R.shouldRequestReceipt(pay({ slipAmount: null, amountMatch: false }), ENV).ok, true);
  assert.strictEqual(R.shouldRequestReceipt(pay({ aiFlags: ["amount_mismatch"], amountMatch: false }), ENV).ok, true);
  // STRICT=1 คืนเกณฑ์เดิม
  const STRICT = { ...ENV, RENT_RECEIPT_STRICT: "1" };
  assert.strictEqual(R.shouldRequestReceipt(pay({ amountMatch: false }), STRICT).reason, "amount_not_verified");
  assert.strictEqual(R.shouldRequestReceipt(pay({ slipAmount: null }), STRICT).reason, "amount_not_verified");
  assert.strictEqual(R.shouldRequestReceipt(pay({ aiFlags: ["duplicate_ref"] }), STRICT).reason, "ai_flags:duplicate_ref");
  assert.deepStrictEqual({ ...R.shouldRequestReceipt(pay(), STRICT) }, { ok: true });

  // handleConfirmedPayment with mocks
  function mk(payment, gasReply) {
    const state = { payments: [payment], pushed: [], calls: [] };
    const deps = {
      env: ENV, adminUser: "ADMIN",
      loadPayments: async () => JSON.parse(JSON.stringify(state.payments)),
      savePayments: async (p) => { state.payments = p; },
      loadRooms: async () => roomsStore,
      linePush: async (to, msgs) => { state.pushed.push(msgs[0].text); },
      fetch: async (url, opts) => { state.calls.push({ url, body: JSON.parse(opts.body) }); return gasReply(); },
    };
    return { state, deps };
  }
  const ok200 = (obj) => () => ({ status: 200, text: async () => JSON.stringify(obj) });

  // success (preview)
  let t = mk(pay({ roomNumber: "310, 408" }), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create", invoiceNo: "IVB1" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 1);
  assert.strictEqual(t.state.calls[0].body.action, "rentReceipt");
  assert.strictEqual(t.state.calls[0].body.mode, "preview");
  assert.strictEqual(t.state.calls[0].body.paidDate, "2026-12-05");
  assert.deepStrictEqual(t.state.calls[0].body.rooms.map((r) => r.roomNumber), ["310"]);
  assert.strictEqual(t.state.payments[0].receipt.results[0].status, "would_create");
  assert.deepStrictEqual(t.state.payments[0].receipt.missing, ["408"]);
  assert.ok(t.state.pushed[0].includes("ออกได้") && t.state.pushed[0].includes("408")); // 408 ไม่มีลิงก์ = มีปัญหา -> แจ้ง
  assert.ok(!JSON.stringify(t.state.payments[0].receipt).includes("aprty")); // ไม่เก็บลิงก์

  // ทุกห้องสำเร็จ -> เงียบ (แต่บันทึกผลลง payment) ; NOTIFY=all -> แจ้ง
  t = mk(pay(), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.pushed.length, 0);
  assert.strictEqual(t.state.payments[0].receipt.results[0].status, "would_create");
  t = mk(pay(), ok200({ ok: true, mode: "create", results: [{ roomNumber: "310", status: "created", receiptId: "9" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.pushed.length, 0);
  t = mk(pay(), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  t.deps.env = { ...ENV, RENT_RECEIPT_NOTIFY: "all" };
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.pushed.length, 1);
  // ห้องหนึ่งข้าม -> แจ้ง
  t = mk(pay(), ok200({ ok: true, mode: "create", results: [{ roomNumber: "310", status: "skipped", reason: "invoice_already_paid" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.pushed.length, 1);

  // already requested -> second call does nothing
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 1);

  // GAS error -> admin told, never throws
  t = mk(pay(), ok200({ ok: false, error: "unauthorized" }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.ok(t.state.pushed[0].includes("ทำไม่สำเร็จ"));
  assert.strictEqual(t.state.payments[0].receipt.error, "GAS: unauthorized");

  // network failure
  t = mk(pay(), () => { throw new Error("ECONNRESET"); });
  await R.handleConfirmedPayment("1", t.deps);
  assert.ok(t.state.pushed[0].includes("ECONNRESET"));

  // http 500
  t = mk(pay(), () => ({ status: 500, text: async () => "oops" }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.ok(t.state.pushed[0].includes("http 500"));

  // ยอดสลิปไม่ตรง (เช่น หัก ณ ที่จ่าย) -> ค่าเริ่มต้นยังเรียก GAS ออกใบเสร็จ ; STRICT=1 -> ไม่เรียก แจ้งแอดมิน
  t = mk(pay({ amountMatch: false, aiFlags: ["amount_mismatch"] }), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 1);
  t = mk(pay({ amountMatch: false }), ok200({ ok: true, results: [] }));
  t.deps.env = { ...ENV, RENT_RECEIPT_STRICT: "1" };
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 0);
  assert.ok(t.state.pushed[0].includes("ออกเองใน Apartmentery"));

  // วิธีจ่าย: คีย์เองไม่มีรูป = เงินสด ; มีรูป/สลิปจากผู้เช่า = โอน
  assert.strictEqual(R.paymentMethodFor(pay()), "transfer");
  assert.strictEqual(R.paymentMethodFor(pay({ manualEntry: true })), "cash");
  assert.strictEqual(R.paymentMethodFor(pay({ manualEntry: true, hasSlipImage: false })), "cash");
  assert.strictEqual(R.paymentMethodFor(pay({ manualEntry: true, hasSlipImage: true })), "transfer");

  // หมายเหตุ = ค่าปรับ ; ไม่มีค่าปรับ = ว่าง
  const feeStore = { a: { roomNumber: "310", amount: 4272 }, b: { roomNumber: "103", amount: 4848 } };
  assert.strictEqual(R.feeNoteFor({ roomNumber: "310", slipAmount: 4272, receivedAt: "2026-12-05T05:00:00Z" }, feeStore), "");
  assert.strictEqual(R.feeNoteFor({ roomNumber: "310", slipAmount: 4272, receivedAt: "2026-12-15T05:00:00Z" }, feeStore), "ค่าปรับชำระล่าช้า 8 วัน × 100 = 800 บาท");
  assert.strictEqual(R.feeNoteFor({ roomNumber: "310", slipAmount: 5072, receivedAt: "2026-12-15T05:00:00Z" }, feeStore), "ค่าปรับชำระล่าช้า 8 วัน × 100 = 800 บาท"); // ไม่ขึ้นกับยอดสลิป (หัก ณ ที่จ่ายทำให้ยอดสลิปเชื่อไม่ได้)
  t = mk(pay({ roomNumber: "310, 103", slipAmount: 4272 + 4848, expectedAmount: 9120, receivedAt: "2026-12-15T05:00:00Z", date: null }), ok200({ ok: true, mode: "preview", results: [] }));
  t.deps.loadRooms = async () => ({ ...feeStore, a: { ...feeStore.a, invoiceLink: "https://aprty.co/i/A" }, b: { ...feeStore.b, invoiceLink: "https://aprty.co/i/B" } });
  await R.handleConfirmedPayment("1", t.deps);
  const sent = t.state.calls[0].body.rooms;
  assert.ok(sent[0].note.includes("800 บาท")); // ใส่ที่ห้องแรกเท่านั้น
  assert.strictEqual(sent[1].note, "");

  // manual entry: ยอดตรงกับค่าเช่าห้อง -> ออก (ไม่มีรูป = cash)
  t = mk(pay({ manualEntry: true, slipAmount: 4272 }), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 1);
  assert.strictEqual(t.state.calls[0].body.method, "cash");
  assert.strictEqual(t.state.pushed.length, 0); // สำเร็จ = เงียบ
  assert.ok(R.formatSummary("create", pay({ manualEntry: true }), { results: [{ roomNumber: "310", status: "created" }] }, []).includes("เงินสด"));

  // manual entry ที่แนบรูป -> โอน
  t = mk(pay({ manualEntry: true, hasSlipImage: true, slipAmount: 4272 }), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls[0].body.method, "transfer");

  // manual entry: ยอดที่คีย์ไม่ตรง -> ค่าเริ่มต้นยังออก (แอดมินกดยืนยันแล้ว) ; STRICT=1 -> ไม่เรียก GAS แจ้งแอดมิน
  t = mk(pay({ manualEntry: true, slipAmount: 4000 }), ok200({ ok: true, mode: "preview", results: [{ roomNumber: "310", status: "would_create" }] }));
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 1);
  t = mk(pay({ manualEntry: true, slipAmount: 4000 }), ok200({ ok: true, results: [] }));
  t.deps.env = { ...ENV, RENT_RECEIPT_STRICT: "1" };
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 0);
  assert.ok(t.state.pushed[0].includes("ไม่ตรงกับค่าเช่ารวม"));

  // manualAmountCheck: รวมค่าปรับ (หลังวันที่ 7: 10 ธ.ค. = 3 วัน x 100)
  const lateStore = { a: { roomNumber: "310", amount: 4272 } };
  assert.strictEqual(R.manualAmountCheck({ roomNumber: "310", slipAmount: 4572, receivedAt: "2026-12-10T05:00:00Z" }, lateStore).ok, true);
  assert.strictEqual(R.manualAmountCheck({ roomNumber: "310", slipAmount: 4272, receivedAt: "2026-12-10T05:00:00Z" }, lateStore).ok, true);
  assert.strictEqual(R.manualAmountCheck({ roomNumber: "311", slipAmount: 4272, receivedAt: "2026-12-05T05:00:00Z" }, lateStore).ok, false);

  // mode off -> silent
  t = mk(pay(), ok200({ ok: true, results: [] }));
  t.deps.env = { ...ENV, RENT_RECEIPT_MODE: "off" };
  await R.handleConfirmedPayment("1", t.deps);
  assert.strictEqual(t.state.calls.length, 0);
  assert.strictEqual(t.state.pushed.length, 0);

  // create mode summary
  const txt = R.formatSummary("create", pay(), { results: [{ roomNumber: "310", status: "created" }, { roomNumber: "103", status: "skipped", reason: "amount_mismatch(page=1, console=2)" }] }, []);
  assert.ok(txt.includes("ออกจริง") && txt.includes("✅ 310") && txt.includes("⚠️ 103"));

  console.log("rent-receipt tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
