/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';

  // 时域幅值测量使用完整样本，不使用 Canvas 抽点，也不受 Y 轴显示范围影响。
  function range(frame, channel, start, count, amplitude = false) {
    const raw = frame.kind === 'raw', channels = raw ? frame.channels : 4;
    if (!Number.isInteger(channel) || channel < 0 || channel >= channels || !Number.isInteger(start)
      || !Number.isInteger(count) || start < 0 || count < 1 || start + count > frame.groups) throw new Error('时域测量范围或通道无效。');
    const keys = raw ? ['ADC'] : amplitude ? ['幅度'] : ['I', 'Q'];
    const curves = keys.map(name => ({ name, min: Infinity, max: -Infinity, pp: null }));
    let valid = 0;
    // 整帧 RAW 和 I/Q 复用解析时已有的有效点统计，幅度模式仍按 sqrt(I²+Q²) 单独计算。
    const cached = frame.stats?.[channel];
    if (start === 0 && count === frame.groups && cached && (raw || !amplitude)) {
      valid = frame.valid;
      if (raw) { curves[0].min = cached.min; curves[0].max = cached.max; }
      else {
        curves[0].min = cached.iMin; curves[0].max = cached.iMax;
        curves[1].min = cached.qMin; curves[1].max = cached.qMax;
      }
    } else {
      for (let g = start; g < start + count; g++) {
        if (frame.blank[g]) continue;
        valid++;
        for (let c = 0; c < curves.length; c++) {
          const at = g * 8 + channel * 2;
          const value = raw ? frame.adc[g * channels + channel]
            : amplitude ? Math.hypot(frame.iq[at], frame.iq[at + 1]) : frame.iq[at + c];
          curves[c].min = Math.min(curves[c].min, value); curves[c].max = Math.max(curves[c].max, value);
        }
      }
    }
    curves.forEach(curve => {
      if (valid) curve.pp = curve.max - curve.min;
      else curve.min = curve.max = null;
    });
    return { channel, start, count, valid, curves };
  }
  const api = { range };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.N6Measure = api;
})(globalThis);
