const assert = require('node:assert/strict');
const raw = require('../raw-parser.js');
const measure = require('../measure.js');

// 两路四组，第二组是 BLANK，包含大幅值但不应影响有效数据的峰峰值。
const bytes = new Uint8Array(56), view = new DataView(bytes.buffer);
view.setUint16(0, 0x394d, true); view.setUint16(2, 1, true); view.setUint32(10, 4, true);
const values = [[-100, 100], [8191, -8192], [-300, 300], [400, -400]];
values.forEach((group, g) => {
  view.setUint32(16 + g * 8, g === 1 ? 1 : 0, true);
  group.forEach((value, c) => view.setInt16(20 + g * 8 + c * 2, value, true));
});
view.setUint16(48, 0x454e, true); view.setUint32(50, 4, true);
const frame = raw.parseBytes(bytes, { channels: 2, container: 'v1' })[0];
const full = measure.range(frame, 0, 0, 4);
assert.equal(full.valid, 3); assert.deepEqual(full.curves, [{ name: 'ADC', min: -300, max: 400, pp: 700 }]);
assert.equal(measure.range(frame, 1, 0, 4).curves[0].pp, 700);
const window = measure.range(frame, 0, 0, 3);
assert.equal(window.valid, 2); assert.equal(window.curves[0].pp, 200);
assert.equal(measure.range(frame, 0, 0, 1).curves[0].pp, 0);
const blank = measure.range(frame, 0, 1, 1);
assert.equal(blank.valid, 0); assert.equal(blank.curves[0].pp, null); assert.equal(blank.curves[0].min, null);
// 不要求电平经过零：纯负值的峰峰值也等于 max-min。
const negative = raw.parseBytes(new Uint8Array(new Int16Array([-4, -2]).buffer), { channels: 1 })[0];
assert.equal(measure.range(negative, 0, 0, 2).curves[0].pp, 2);
// 满幅码的精确峰峰值及电压换算。
const rails = raw.parseBytes(new Uint8Array(new Int16Array([-8192, 8191]).buffer), { channels: 1 })[0];
const pp = measure.range(rails, 0, 0, 2).curves[0].pp;
assert.equal(pp, 16383); assert.equal(raw.millivolts(pp, 2), 1999.8779296875);
assert.equal(raw.millivolts(700, 2) / 1000, .08544921875);

// I、Q 各自计算；幅度模式计算 sqrt(I²+Q²) 的最大最小差，不能冒充 I/Q 的 Vpp。
const iq = { groups: 3, blank: new Uint8Array([0, 1, 0]), iq: new Int16Array(24) };
iq.iq[0] = 3; iq.iq[1] = -4; iq.iq[8] = iq.iq[9] = 32767; iq.iq[16] = -5; iq.iq[17] = 12;
assert.deepEqual(measure.range(iq, 0, 0, 3).curves.map(s => s.pp), [8, 16]);
assert.equal(measure.range(iq, 0, 0, 3, true).curves[0].pp, 8);
assert.throws(() => measure.range(frame, 2, 0, 4), /通道/);
assert.throws(() => measure.range(frame, 0, 0, 5), /范围/);
assert.throws(() => measure.range(frame, 0, 0, 0), /范围/);
console.log('PASS time-domain peak-to-peak: max-min, cached/full and selected range, blank exclusion, IQ/amplitude, one sample, negative-only, full-scale voltage');
