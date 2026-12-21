const assert = require("assert");
const FC = require("../flex-cards.js");

function walk(n, fn) { if (!n || typeof n !== "object") return; fn(n); (n.contents || []).forEach((c) => walk(c, fn)); }
function check(msg) {
  assert.strictEqual(msg.type, "flex");
  assert.ok(msg.altText && msg.altText.length <= 400, "altText ต้อง 1-400 ตัวอักษร");
  assert.ok(Buffer.byteLength(JSON.stringify(msg)) < 50000, "Flex ต้อง < 50KB");
  const b = msg.contents;
  assert.strictEqual(b.type, "bubble");
  for (const part of ["header", "body", "footer"]) walk(b[part], (x) => {
    if (x.type === "text") assert.ok(x.text && x.text.trim() !== "" && x.text !== "undefined", "ข้อความว่าง/undefined ใน Flex");
    if (x.type === "box") assert.ok(Array.isArray(x.contents) && x.contents.length > 0, "box ว่าง");
  });
}
const it = (room) => ({ room, name: "Guest " + room, meta: "👥 2 ท่าน", note: "มัดจำ 3,000\nรับแล้ว" });

// 19:00 สรุปแม่บ้าน: ครบทุกหมวด / ว่างทั้งหมด / ห้องเยอะ
let m = FC.buildMaidPlanFlex({ checkIns: [it("113"), it("204")], checkOuts: [it("103")], stayOvers: [it("300")], dateLabel: "วันศุกร์ที่ 20 พฤศจิกายน 2569" });
check(m);
assert.ok(m.altText.includes("เช็คอิน 2 ห้อง") && m.altText.includes("ต่อพัก 1 ห้อง"));
check(FC.buildMaidPlanFlex({ checkIns: [], checkOuts: [], stayOvers: [], dateLabel: "x" }));
check(FC.buildMaidPlanFlex({ checkIns: Array.from({ length: 12 }, (_, i) => it("2" + i)), checkOuts: Array.from({ length: 12 }, (_, i) => it("1" + i)), dateLabel: "x" }));
// ค่า undefined/ว่างต้องไม่หลุดเป็นคำว่า undefined
check(FC.buildMaidPlanFlex({ checkIns: [{ room: "113", name: undefined, meta: "", note: null }], checkOuts: [], dateLabel: undefined }));

// การ์ดเหตุการณ์: ข้ามแถวที่ค่าว่าง
const ev = FC.buildEventFlex({ title: "🚫 ยกเลิกการจอง", sub: "ห้อง 204", info: [["ห้อง", "204"], ["แขก", "Guest"], ["ResId", ""], ["เข้าพัก", "2026-11-20 → 2026-11-22"]], altText: "x" });
check(ev);
assert.strictEqual(ev.contents.body.contents.length, 3);
check(FC.buildEventFlex({ title: "t", info: [], callout: { title: "c", bg: FC.C.amberBg, fg: FC.C.amberTx }, note: "โน้ต" }));

// ป้ายเลขห้องต้องมีแต่เลขห้อง (ไม่ถูกตัด) ชื่อห้องย้ายไปบรรทัดย่อย
const rmItem = FC.fxRoomItem({ room: "204 Allure", name: "Guest", meta: "👤 1 ท่าน", note: "" });
assert.strictEqual(rmItem.contents[0].contents[0].text, "204");
assert.ok(JSON.stringify(rmItem.contents[1]).includes("Allure  ·  👤 1 ท่าน"));
assert.strictEqual(FC.fxRoomItem({ room: "363 Mycondo", name: "G" }).contents[0].contents[0].text, "363");
assert.strictEqual(FC.fxRoomItem({ room: "", name: "G" }).contents[0].contents[0].text, "-");
// รายงานตรวจห้อง Checkout (ข้อมูลตัวอย่างจากรูปที่แม่บ้านส่ง)
const rep = { uid: "203_20261119_1210", roomNum: "203 — Allure", guestName: "Albert Sukharevskiy", inspector: "Htwe", ota: "Airbnb",
  roomStatus: "normal", ready: "พร้อม", lateCheckout: "ไม่มี", elecUnit: 0, elecTotal: 0, chargeAmount: 0, chargeNote: "",
  issues: ["ไม่มีขยะตกค้าง"], damages: [], repairs: [], extraNote: "",
  driveLinks: [{ label: "Room 1", url: "https://drive.google.com/file/d/AAA/view" }, { label: "Room 2", url: "https://drive.google.com/file/d/BBB/view" }],
  checkDate: "2026-11-19", checkTime: "12:10" };
let cr = FC.buildCheckoutReportFlex(rep); check(cr);
assert.strictEqual(cr.contents.footer.contents.filter((x) => x.type === "button").length, 2);
assert.ok(cr.altText.includes("203") && cr.altText.includes("ปกติ"));
cr = FC.buildCheckoutReportFlex(Object.assign({}, rep, { roomStatus: "major", elecUnit: 12.5, elecTotal: 100, chargeAmount: 1500, chargeNote: "จานแตก", damages: ["ทีวีร้าว"], repairs: ["เปลี่ยนทีวี"], extraNote: "ติดต่อแขกแล้ว", driveLinks: [], lateCheckout: "14:00" }));
check(cr); assert.strictEqual(cr.contents.footer.contents.filter((x) => x.type === "button").length, 0);
check(FC.buildCheckoutReportFlex(Object.assign({}, rep, { roomStatus: "ไม่รู้จัก", guestName: "", issues: [], driveLinks: [] })));

// ปุ่มแดชบอร์ดเฉพาะ https
assert.ok(FC.fxBubble({ title: "t", sub: "s", rows: [FC.fx("a")], dashboardUrl: "https://x.co" }).contents.footer);
assert.strictEqual(FC.fxBubble({ title: "t", sub: "s", rows: [FC.fx("a")], dashboardUrl: "http://x.co" }).contents.footer, undefined);

// สวิตช์ย้อนกลับเป็นข้อความ
process.env.BOT_CARD_FORMAT = "text"; assert.strictEqual(FC.useCards(), false);
delete process.env.BOT_CARD_FORMAT; assert.strictEqual(FC.useCards(), true);
console.log("flex-cards tests OK");

// ── งานจดมิเตอร์ในการ์ดแม่บ้าน: บรรทัดงานแยก + แถวสรุป + คำอธิบายที่บันทึกเลข ──
{
  const assertM = require("assert");
  const FCm = require("../flex-cards.js");
  const txt = (o) => JSON.stringify(o);
  const withTask = FCm.buildMaidPlanFlex({
    checkIns: [{ room: "205 Allure", name: "Ivan", meta: "👤 1 ท่าน", task: "จดเลขมิเตอร์ไฟตอนเช็คอิน (ก่อนแขกเข้าห้อง) + ถ่ายรูป" }],
    checkOuts: [{ room: "214 Legacy", name: "Bob", meta: "👤 2 ท่าน" }], stayOvers: [], dateLabel: "x",
  });
  const j = txt(withTask);
  assertM.ok(j.includes("🔌 จดเลขมิเตอร์ไฟตอนเช็คอิน"), "task line shown");
  assertM.ok(j.includes('"จดมิเตอร์ไฟ"') && j.includes("1 ห้อง"), "summary row counts meter rooms");
  assertM.ok(j.includes("dashboard › เมนู แม่บ้าน › แท็บ ค่าไฟ"), "tells where to record");
  assertM.ok(withTask.altText.includes("จดมิเตอร์ 1 ห้อง"));
  const none = txt(FCm.buildMaidPlanFlex({ checkIns: [{ room: "205", name: "A", meta: "" }], checkOuts: [], stayOvers: [], dateLabel: "x" }));
  assertM.ok(!none.includes("จดมิเตอร์") && !none.includes("🔌"), "no meter text when no task");
  const monthEnd = txt(FCm.buildMaidPlanFlex({ checkIns: [], checkOuts: [], stayOvers: [], meterTasks: [{ room: "204 Elegance", name: "B", task: "จดเลขมิเตอร์ไฟสิ้นเดือน + ถ่ายรูป" }], dateLabel: "x" }));
  assertM.ok(monthEnd.includes("🔌 งานจดมิเตอร์ไฟ") && monthEnd.includes("🔌 จดเลขมิเตอร์ไฟสิ้นเดือน"));
  console.log("flex-cards meter-task tests OK");
}
