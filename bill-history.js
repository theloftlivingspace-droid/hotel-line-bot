// ประวัติบิลเก็บตาม "เดือนของบิล" (เดือนครบกำหนดชำระ) ไม่ใช่เดือนที่อัปโหลด
function defaultBillMonth(now = new Date()) {
  const b = new Date(now.getTime() + 7 * 3600 * 1000); // Asia/Bangkok
  // อัปโหลดตั้งแต่วันที่ 20 = บิลของเดือนถัดไป
  const d = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + (b.getUTCDate() >= 20 ? 1 : 0), 1));
  return d.toISOString().slice(0, 7);
}

const snapshot = rooms => Object.values(rooms).map(r => ({ roomNumber: r.roomNumber, tenantName: r.tenantName, amount: r.amount, invoiceLink: r.invoiceLink, lineUserId: r.lineUserId }));

function recordBills(history, { billMonth, oldRooms, newRooms, now = new Date() }) {
  const out = history.slice();
  // ครั้งแรกหลังเปลี่ยนระบบ: เก็บชุดเก่าที่กำลังจะถูกทับไว้ด้วย (ไม่รู้เดือนแน่ชัด)
  if (!out.some(h => h.billMonth)) {
    out.unshift({ month: `ก่อน ${billMonth}`, archivedAt: now.toISOString(), rooms: snapshot(oldRooms) });
  }
  const rest = out.filter(h => h.billMonth !== billMonth);
  rest.unshift({ month: billMonth, billMonth, archivedAt: now.toISOString(), rooms: snapshot(newRooms) });
  // รายการตามเดือนบิลเรียงใหม่ไปเก่า รายการแบบเดิมต่อท้ายตามลำดับเดิม
  const dated = rest.filter(h => h.billMonth).sort((a, b) => b.billMonth.localeCompare(a.billMonth));
  return [...dated, ...rest.filter(h => !h.billMonth)].slice(0, 24);
}

// รายการแบบเดิมติดป้ายเป็นเดือนที่อัปโหลด แต่เก็บบิลของเดือนก่อนหน้า
// ปรับป้ายเฉพาะตอนแสดงผล ไม่แก้ข้อมูลที่เก็บไว้
function displayHistory(history) {
  return history.map(h => {
    const m = !h.billMonth && /^(\d{4})-(\d{2})$/.exec(h.month);
    if (!m) return h;
    return { ...h, month: new Date(Date.UTC(+m[1], +m[2] - 2, 1)).toISOString().slice(0, 7) };
  });
}

module.exports = { defaultBillMonth, recordBills, displayHistory };
