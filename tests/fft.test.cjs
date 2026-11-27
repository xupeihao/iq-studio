const assert = require('node:assert/strict');
const fs = require('node:fs');
const spectrum = require('../fft.js');
const raw = require('../raw-parser.js');

function sine(count, hz, sampleRate, amplitude = 1000, dc = 0) {
  return Float64Array.from({ length: count }, (_, i) => dc + amplitude * Math.sin(2 * Math.PI * hz * i / sampleRate));
}
function close(actual, expected, tolerance, label) {
  assert(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} versus ${expected}`);
}
// 整频点矩形窗，校验幅度标定、DC 和 Nyquist 特殊点；非整频点用 501 kHz 校验插值。
let result = spectrum.analyze(sine(4096, 375000, 24000000, 1000, 73), { sampleRate: 24000000, window: 'rectangular', targetHz: 375000 });
close(result.peaks[0].hz, 375000, 1e-5, 'coherent frequency');
close(result.peaks[0].amplitude, 1000, 1e-7, 'coherent amplitude');
close(result.peaks[0].dbfs, 20 * Math.log10(1000 / 8192), 1e-7, 'dBFS');
close(result.amplitudes[0], 0, 1e-8, 'DC removed'); close(result.target.amplitude, 1000, 1e-8, 'target DTFT');
result = spectrum.analyze(sine(4096, 501000, 24000000, 1000, 73), { sampleRate: 24000000, targetHz: 501000 });
close(result.peaks[0].hz, 501000, 120, '501k off-bin estimate');
close(result.target.amplitude, 1000, .01, '501k target amplitude');
assert.equal(result.binHz, 5859.375);
result = spectrum.analyze(new Float64Array(1024).fill(50), { sampleRate: 24000000 });
assert.equal(result.peaks.length, 0);
result = spectrum.analyze(new Float64Array(1024).fill(50), { sampleRate: 24000000, window: 'rectangular', removeDC: false });
close(result.amplitudes[0], 50, 1e-10, 'DC no double');
result = spectrum.analyze(Float64Array.from({ length: 1024 }, (_, i) => i % 2 ? -500 : 500), { sampleRate: 24000000, window: 'rectangular', targetHz: 12000000 });
close(result.amplitudes[512], 500, 1e-8, 'Nyquist no double'); close(result.target.amplitude, 500, 1e-8, 'Nyquist DTFT');
result = spectrum.analyze(sine(3983, 501000, 24000000), { sampleRate: 24000000 });
assert.equal(result.count, 3983); assert.equal(result.size, 4096); assert.equal(result.recordHz, 24000000 / 3983);
const x = sine(4096, 501000, 24000000), y = sine(4096, 2000000, 24000000, 200);
result = spectrum.analyze(x.map((value, i) => value + y[i]), { sampleRate: 24000000 });
close(result.peaks[0].hz, 501000, 120, 'multi strongest'); close(result.peaks[1].hz, 2000000, 120, 'multi secondary');
assert.equal(spectrum.csv(result).split('\r\n').length, result.size / 2 + 2);
assert.throws(() => spectrum.analyze(new Float64Array(15), { sampleRate: 1 }), /16/);
assert.throws(() => spectrum.analyze(new Float64Array(16), { sampleRate: 0 }), /采样率/);
assert.throws(() => spectrum.analyze(new Float64Array(16), { sampleRate: 10, window: 'fake' }), /窗函数/);
const bad = new Float64Array(16); bad[3] = NaN;
assert.throws(() => spectrum.analyze(bad, { sampleRate: 10 }), /非有限/);
assert.equal(spectrum.analyze(x, { sampleRate: 24000000, targetHz: 13000000 }).target, null);

const frame = raw.demo({ channels: 4 }).frames[0];
frame.blank[100] = 1; frame.blank[1000] = 1;
let selected = spectrum.frameSamples(frame, 2, 0, 4096, 1024);
assert.equal(selected.start, 1001); assert.equal(selected.used, 1024); assert.equal(selected.capped, true);
assert.equal(selected.excluded, 1001); assert.equal(selected.samples[0], frame.adc[1001 * 4 + 2]);
assert.throws(() => spectrum.frameSamples(frame, 9, 0, 100, 1024), /通道/);
const iq = { groups: 16, blank: new Uint8Array(16), iq: new Int16Array(16 * 8) }; iq.iq[1] = 123;
assert.equal(spectrum.frameSamples(iq, 0, 0, 16, 1024, 'q').samples[0], 123);

// 真实 RAW 文件只从用户提供的位置读取；用直接 DFT 独立核对 FFT 频点幅度。
if (process.argv[2]) {
  const capture = raw.parse(fs.readFileSync(process.argv[2], 'utf8'), process.argv[2], {
    channels: 1, skipHead: 64, skipTail: 16, expectedGroups: 4096,
  }).frames[0];
  result = spectrum.analyze(capture.adc, { sampleRate: 24000000, targetHz: 501000 });
  const k = result.peaks[0].bin, count = capture.adc.length;
  let re = 0, im = 0, sum = 0;
  for (let i = 0; i < count; i++) {
    const w = .5 - .5 * Math.cos(2 * Math.PI * i / (count - 1)), v = (capture.adc[i] - result.mean) * w;
    sum += w; re += v * Math.cos(2 * Math.PI * k * i / result.size); im -= v * Math.sin(2 * Math.PI * k * i / result.size);
  }
  close(result.peaks[0].amplitude, 2 * Math.hypot(re, im) / sum, 1e-6, 'real direct DFT');
  close(result.peaks[0].hz, 164130.46, 1, 'real capture strongest');
  console.log(JSON.stringify({ strongestHz: result.peaks[0].hz, strongestDbfs: result.peaks[0].dbfs,
    target501k: result.target, top: result.peaks.slice(0, 5) }, null, 2));
}
console.log('PASS FFT: coherent/off-bin 501k, amplitude, dBFS, DC/Nyquist, multitone, zero padding, contiguous BLANK handling, IQ component, CSV and validation');
