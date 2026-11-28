const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const raw = require('../raw-parser.js');
const { seriesPoints } = require('../plot.js');

function encode(samples, channels, settings = {}) {
  const data = new Uint8Array(samples.length * 2), view = new DataView(data.buffer);
  const groups = samples.length / channels;
  samples.forEach((sample, index) => {
    const g = Math.floor(index / channels), c = index % channels;
    const offset = settings.layout === 'planar' ? (c * groups + g) * 2 : index * 2;
    const word = settings.encoding === 'low14' ? sample & 0x3fff
      : settings.encoding === 'high14' ? (sample & 0x3fff) << 2
        : settings.encoding === 'offset14' ? sample + 8192 : sample & 0xffff;
    view.setUint16(offset, word, settings.endian !== 'big');
  });
  return data;
}
const samples = [-8192, -1, 0, 8191, 0, 100, -100, 1];
for (const encoding of ['signed16', 'low14', 'high14', 'offset14']) {
  for (const endian of ['little', 'big']) for (const layout of ['interleaved', 'planar']) {
    const settings = { channels: 4, encoding, endian, layout };
    assert.deepEqual([...raw.parseBytes(encode(samples, 4, settings), settings)[0].adc], samples);
  }
}
for (const channels of [1, 2, 4, 8]) {
  const frame = raw.parseBytes(encode(samples, channels), { channels })[0];
  assert.equal(frame.channels, channels); assert.equal(frame.groups, samples.length / channels);
  assert.equal(frame.quality, null); assert.equal(frame.ping, null); assert.equal(frame.framed, false);
  assert.equal(raw.csv(frame).split('\r\n').length, frame.groups + 1);
}
const dc = raw.parseBytes(encode([100, 100, 100, 100], 1), { channels: 1 })[0];
assert.equal(dc.stats[0].mean, 100); assert.equal(dc.stats[0].rms, 100); assert.equal(dc.stats[0].acRms, 0);
assert.equal(raw.millivolts(-8192, 2), -1000); assert.equal(raw.millivolts(4096, 2), 500);
assert.equal(raw.millivolts(-8192, 2.4), -1200); assert.equal(raw.millivolts(4096, 2.4), 600);
assert.throws(() => raw.millivolts(0, 0));
assert.throws(() => raw.parseBytes(encode([10000], 1), { channels: 1 }), /14 位/);
assert.throws(() => raw.parseBytes(new Uint8Array(7)), /整数倍/);
assert.throws(() => raw.parseBytes(new Uint8Array(8), { expectedGroups: 2 }), /预期/);
assert.throws(() => raw.parseBytes(new Uint8Array(8), { channels: 3 }), /通道数/);
assert.throws(() => raw.parseBytes(new Uint8Array(8), { skipHead: 0.1 }), /整数/);
assert.throws(() => raw.parseBytes(new Uint8Array(8), { container: 'v1', layout: 'planar' }), /交织/);
const padded = new Uint8Array(20); padded.set(encode(samples, 4), 2);
assert.deepEqual([...raw.parseBytes(padded, { skipHead: 2, skipTail: 2 })[0].adc], samples);

function framed() {
  const bytes = new Uint8Array(24 + 2 * 12), view = new DataView(bytes.buffer);
  view.setUint16(0, 0x394d, true); view.setUint16(2, 1, true); view.setUint32(4, 77, true);
  view.setUint16(8, 15, true); view.setUint32(10, 2, true);
  view.setUint32(16, 1, true); bytes.set(encode(samples.slice(0, 4), 4), 20);
  bytes.set(encode(samples.slice(4), 4), 32);
  view.setUint16(40, 0x454e, true); view.setUint32(42, 2, true);
  return bytes;
}
const shell = framed(), frame = raw.parseBytes(shell, { container: 'v1' })[0];
assert.deepEqual([...frame.adc], samples); assert.equal(frame.ping, 77); assert.equal(frame.blankCount, 1);
assert.equal(frame.stats[0].mean, 0); assert.equal(frame.valid, 1); assert.equal(frame.firstValid, 1);
assert.deepEqual(frame.raw, shell);
const multi = new Uint8Array(shell.length * 2); multi.set(shell); multi.set(shell, shell.length);
assert.equal(raw.parseBytes(multi, { container: 'v1' }).length, 2);
assert.throws(() => raw.parseBytes(shell.slice(0, -1), { container: 'v1' }), /长度不足/);
const bad = shell.slice(); bad[bad.length - 2] = 1;
assert.throws(() => raw.parseBytes(bad, { container: 'v1' }), /异常标志/);
const blank = shell.slice(); blank[28] = 1;
assert.equal(raw.parseBytes(blank, { container: 'v1' })[0].stats[0].rms, null);

const bytes = encode(samples, 4);
const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join(' ');
const log = `[16:00:00.000]收←◆[192.168.77.2:5000] ${hex.slice(0, 21)}\n\n[16:00:00.001]收←◆[192.168.77.2:5000] ${hex.slice(21)}`;
assert.deepEqual([...raw.parse(log, 'capture.txt').frames[0].adc], samples);
assert.throws(() => raw.parse('前 10 字节已裁剪', 'capture.txt'), /裁剪/);

const large = raw.demo({ channels: 8 }).frames[0];
large.adc[123 * 8 + 7] = 4096;
large.adc[124 * 8 + 7] = -6000;
const points = seriesPoints(large, 7, 0, 0, large.groups, 100, false, false, 2);
assert.equal(Math.max(...points.map(p => p.max)), 8192);
assert.equal(Math.min(...points.map(p => p.min)), -12000);
// 浏览器测试使用临时生成的确定性 RAW 日志，绝不复制用户实测文件进仓库。
const output = path.resolve(__dirname, '../build/qa'); fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'raw-test.txt'), log);
fs.writeFileSync(path.join(output, 'raw-shell.bin'), shell);
fs.writeFileSync(path.join(output, 'raw-eight.bin'), large.raw);
console.log('PASS RAW: 4 encodings, 2 endians, 2 layouts, 1/2/4/8 channels, signed limits, UDP logs, frame shell, exact CSV/BIN, ADC mV, DC/RMS, length rejection, peak display');
