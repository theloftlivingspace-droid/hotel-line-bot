const s=require('fs').readFileSync('email-sync.js','utf8');
eval(s.slice(s.indexOf('function fixYearRollover'), s.indexOf('// ─────', s.indexOf('function isoDate'))));
const assert=require('assert');
const p=(a,b,r)=>{const i=isoDate(a,r);return [i,fixYearRollover(i,isoDate(b,r))]};
const d='2026-12-30T02:12:31Z';
assert.deepStrictEqual(p('2nd January','1st February',d),['2027-01-02','2027-02-01']);
assert.deepStrictEqual(p('30th December','2nd January',d),['2026-12-30','2027-01-02']);
assert.deepStrictEqual(p('31st October','31st January','2026-10-15'),['2026-10-31','2027-01-31']);
assert.deepStrictEqual(p('5th March','9th March','2026-03-01'),['2026-03-05','2026-03-09']);
// อีเมลเก่าที่อ่านซ้ำหลังขึ้นปีใหม่ต้องได้ปีเดิม
assert.strictEqual(isoDate('28th December','2026-12-20'),'2026-12-28');
console.log('all passed');
