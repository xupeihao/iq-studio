const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const parser = require('../parser.js');
const { seriesPoints } = require('../plot.js');

function counter(groups, ping = 9) {
  const bytes = new Uint8Array(24 + groups * 20), view = new DataView(bytes.buffer);
  view.setUint16(0, 0x394d, true); view.setUint16(2, 1, true); view.setUint32(4, ping, true);
  view.setUint16(8, 31, true); view.setUint32(10, groups, true);
  for (let g = 0; g < groups; g++) for (let c = 0; c < 4; c++) {
    view.setInt16(20 + 20 * g + c * 4, g & 65535, true);
    view.setInt16(22 + 20 * g + c * 4, 0x4000 + c, true);
  }
  view.setUint16(bytes.length - 8, 0x454e, true); view.setUint32(bytes.length - 6, groups, true);
  return bytes;
}
function log(bytes) {
  let result = '';
  for (let offset = 0; offset < bytes.length; offset += 1400) {
    result += '[16:00:00.000]收←◆[192.168.77.2:5000] ';
    result += Array.from(bytes.slice(offset, offset + 1400), x => x.toString(16).padStart(2, '0')).join(' ') + '\n\n';
  }
  return result;
}
const bytes = counter(100000);
const raw = parser.parse(bytes, 'capture.bin').frames[0];
assert.equal(raw.groups, 100000); assert.equal(raw.bytes, 2000024); assert.equal(raw.valid, 100000);
assert.equal(raw.iq[65535 * 8], -1); assert.equal(raw.iq[65536 * 8], 0);
assert.equal(raw.stats[0].iMin, -32768); assert.equal(raw.stats[0].iMax, 32767);
assert.deepEqual(parser.parse(log(bytes), 'capture.txt').frames[0].raw, bytes);
const csv = parser.csv(raw).split('\r\n');
assert.equal(csv.length, 100001); assert(csv[65537].startsWith('65536,0,0,16384'));
const small = counter(64), multi = new Uint8Array(small.length * 2); multi.set(small); multi.set(small, small.length);
assert.equal(parser.parseFrames(multi).length, 2);
assert.throws(() => parser.parseFrames(bytes.slice(1400)), /帧头/);
assert.throws(() => parser.parseFrames(bytes.slice(0, -224)), /缺 224/);
assert.throws(() => parser.parse('[前 1 字节已裁剪]', 'log.txt'), /裁剪/);
assert.throws(() => parser.parse('some text', 'log.txt'), /HEX/);
assert.throws(() => parser.parseFrames(new Uint8Array(0)), /为空/);
let invalid = small.slice(); invalid[invalid.length - 2] = 1;
assert.throws(() => parser.parseFrames(invalid), /异常标志/);
invalid = small.slice(); invalid[16] = 2; assert.throws(() => parser.parseFrames(invalid), /非法状态/);
invalid = small.slice(); invalid[8] = 1; assert.throws(() => parser.parseFrames(invalid), /四通道/);
const demo = parser.demo()[0]; assert.equal(demo.valid, 3983); assert.equal(demo.blankCount, 17);
assert.equal(demo.firstValid, 17); assert(demo.stats[0].iRms > 2 && demo.stats[0].iRms < 3);
const allBlank = small.slice(); for (let g = 0; g < 64; g++) allBlank[16 + g * 20] = 1;
const blankFrame = parser.parseFrames(allBlank)[0]; assert.equal(blankFrame.valid, 0); assert.equal(blankFrame.stats[0].iRms, null);
const spike = parser.parseFrames(counter(4000))[0]; spike.iq.fill(0); spike.iq[123 * 8] = 30000; spike.iq[124 * 8] = -20000;
const envelope = seriesPoints(spike, 0, 0, 0, 4000, 100, false, false);
assert.equal(Math.max(...envelope.map(p => p.max)), 30000); assert.equal(Math.min(...envelope.map(p => p.min)), -20000);
assert.equal(seriesPoints(spike, 0, 0, 120, 10, 100, false, false).length, 10);
assert.equal(parser.parse(log(small), 'single.txt').peer, '192.168.77.2:5000');
assert.throws(() => parser.parse(log(small) + log(small).replaceAll('192.168.77.2', '192.168.77.3'), 'mixed.txt'), /多个网络来源/);

// 可选真实记录检查，文件留在用户原位置，不复制进仓库。
for (const name of process.argv.slice(2)) {
  const content = /\.bin$/i.test(name) ? new Uint8Array(fs.readFileSync(name)) : fs.readFileSync(name, 'utf8');
  const result = parser.parse(content, name);
  console.log(`PASS real file: ${path.basename(name)}: ${result.frames.length} frame(s), ${result.sourceBytes} bytes`);
}
console.log('PASS parser: 100k signed IQ, TXT/BIN, multiframe, validity flags, missing/clipped rejection, CSV, demo and peak-preserving draw');
