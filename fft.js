/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';
  const MAX_POINTS = 262144;

  // 原地 radix-2 FFT。窗函数、幅度标定和频率估计放在 analyze 中，便于单独验证。
  function transform(real, imag) {
    const n = real.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [real[i], real[j]] = [real[j], real[i]]; [imag[i], imag[j]] = [imag[j], imag[i]]; }
    }
    for (let length = 2; length <= n; length *= 2) {
      const angle = -2 * Math.PI / length, stepReal = Math.cos(angle), stepImag = Math.sin(angle);
      for (let base = 0; base < n; base += length) {
        let wr = 1, wi = 0;
        for (let k = 0; k < length / 2; k++) {
          const a = base + k, b = a + length / 2;
          const re = real[b] * wr - imag[b] * wi, im = real[b] * wi + imag[b] * wr;
          real[b] = real[a] - re; imag[b] = imag[a] - im; real[a] += re; imag[a] += im;
          const next = wr * stepReal - wi * stepImag; wi = wr * stepImag + wi * stepReal; wr = next;
        }
      }
    }
  }

  function analyze(samples, settings = {}) {
    const { sampleRate, window = 'hann', removeDC = true, fullScale = 8192, targetHz = 0 } = settings;
    const count = samples.length;
    if (count < 16 || count > MAX_POINTS) throw new Error(`FFT 需要 16～${MAX_POINTS} 个连续有效样本。`);
    if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(fullScale) || fullScale <= 0) throw new Error('FFT 采样率或满量程无效。');
    if (!['hann', 'rectangular'].includes(window)) throw new Error('FFT 窗函数无效。');
    let size = 1; while (size < count) size *= 2;
    const real = new Float64Array(size), imag = new Float64Array(size);
    let mean = 0;
    for (const value of samples) { if (!Number.isFinite(value)) throw new Error('FFT 数据中存在非有限数值。'); mean += value; }
    mean /= count;
    let sumWindow = 0, targetReal = 0, targetImag = 0;
    const targetValid = Number.isFinite(targetHz) && targetHz > 0 && targetHz <= sampleRate / 2;
    for (let i = 0; i < count; i++) {
      const weight = window === 'hann' ? .5 - .5 * Math.cos(2 * Math.PI * i / (count - 1)) : 1;
      real[i] = (samples[i] - (removeDC ? mean : 0)) * weight; sumWindow += weight;
      if (targetValid) {
        const angle = 2 * Math.PI * targetHz * i / sampleRate;
        targetReal += real[i] * Math.cos(angle); targetImag -= real[i] * Math.sin(angle);
      }
    }
    transform(real, imag);
    const amplitudes = new Float64Array(size / 2 + 1), dbfs = new Float64Array(amplitudes.length);
    const toDb = amplitude => amplitude > 0 ? 20 * Math.log10(amplitude / fullScale) : -300;
    for (let k = 0; k < amplitudes.length; k++) {
      amplitudes[k] = Math.hypot(real[k], imag[k]) * (k === 0 || k === size / 2 ? 1 : 2) / sumWindow;
      dbfs[k] = toDb(amplitudes[k]);
    }
    // 寻找局部峰，不把同一主瓣相邻频点当成多个不同信号。低于数值噪声的峰忽略。
    const candidates = [];
    for (let k = 1; k < amplitudes.length; k++) {
      if (amplitudes[k] > fullScale * 1e-12 && amplitudes[k] > amplitudes[k - 1]
        && (k === size / 2 || amplitudes[k] >= amplitudes[k + 1])) candidates.push(k);
    }
    candidates.sort((a, b) => amplitudes[b] - amplitudes[a]);
    const peaks = [];
    const minSeparation = Math.max(1, Math.ceil((window === 'hann' ? 2 : 1) * size / count));
    for (const bin of candidates) {
      if (peaks.some(p => Math.abs(p.bin - bin) < minSeparation)) continue;
      let shift = 0;
      if (bin > 1 && bin < size / 2 && amplitudes[bin - 1] > amplitudes[bin] * 1e-10 && amplitudes[bin + 1] > amplitudes[bin] * 1e-10) {
        const a = Math.log(amplitudes[bin - 1]), b = Math.log(amplitudes[bin]), c = Math.log(amplitudes[bin + 1]);
        const denominator = a - 2 * b + c;
        if (denominator) shift = Math.max(-.5, Math.min(.5, .5 * (a - c) / denominator));
      }
      peaks.push({ bin, binHz: bin * sampleRate / size, hz: (bin + shift) * sampleRate / size,
        amplitude: amplitudes[bin], dbfs: dbfs[bin] });
      if (peaks.length === 8) break;
    }
    const targetAmplitude = targetValid ? Math.hypot(targetReal, targetImag) * (targetHz === sampleRate / 2 ? 1 : 2) / sumWindow : null;
    return { count, size, sampleRate, mean, window, removeDC, fullScale, amplitudes, dbfs, peaks,
      binHz: sampleRate / size, recordHz: sampleRate / count, duration: count / sampleRate,
      target: targetValid ? { hz: targetHz, amplitude: targetAmplitude, dbfs: toDb(targetAmplitude) } : null };
  }

  // 只取最长连续有效段，不拼接 BLANK 两侧的数据，以免人为改变采样时间关系。
  function frameSamples(frame, channel, start, count, limit, component = 'i') {
    const raw = frame.kind === 'raw', channels = raw ? frame.channels : 4;
    if (!Number.isInteger(channel) || channel < 0 || channel >= channels || !Number.isInteger(start) || start < 0
      || !Number.isInteger(count) || count < 1 || start + count > frame.groups) throw new Error('FFT 通道或分析范围无效。');
    const cap = limit || MAX_POINTS;
    if (!Number.isInteger(cap) || cap < 16 || cap > MAX_POINTS) throw new Error('FFT 点数上限无效。');
    let bestStart = start, bestCount = 0, runStart = start, runCount = 0;
    for (let g = start; g < start + count; g++) {
      if (frame.blank[g]) { runStart = g + 1; runCount = 0; continue; }
      runCount++;
      if (runCount > bestCount) { bestCount = runCount; bestStart = runStart; }
    }
    const used = Math.min(bestCount, cap), samples = new Float64Array(used);
    for (let i = 0; i < used; i++) samples[i] = raw ? frame.adc[(bestStart + i) * channels + channel]
      : frame.iq[(bestStart + i) * 8 + channel * 2 + (component === 'q' ? 1 : 0)];
    return { samples, start: bestStart, used, selectedCount: count, capped: bestCount > cap,
      excluded: count - bestCount, fullScale: raw ? 8192 : 32768 };
  }

  function csv(result) {
    const lines = ['frequency_Hz,peak_amplitude_codes,amplitude_dBFS'];
    for (let k = 0; k < result.amplitudes.length; k++) lines.push(`${k * result.binHz},${result.amplitudes[k]},${result.dbfs[k]}`);
    return '\uFEFF' + lines.join('\r\n');
  }
  const api = { analyze, frameSamples, csv, MAX_POINTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.N6Spectrum = api;
})(globalThis);
