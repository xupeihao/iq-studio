/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const frequency = hz => hz >= 1000000 ? `${(hz / 1000000).toFixed(4)} MHz` : `${(hz / 1000).toFixed(3)} kHz`;

  class SpectrumPlot {
    constructor(canvas) {
      this.canvas = canvas; this.data = null;
      this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(canvas);
      canvas.addEventListener('pointermove', event => {
        if (!this.data) return;
        const rect = canvas.getBoundingClientRect(), fraction = Math.max(0, Math.min(1, (event.clientX - rect.left - 65) / (rect.width - 85)));
        const { result, min, max, unit, multiplier } = this.data;
        const bin = Math.max(0, Math.min(result.amplitudes.length - 1, Math.round((min + fraction * (max - min)) / result.binHz)));
        const label = unit === 'v' ? 'V 峰值' : unit === 'mv' ? 'mV 峰值' : '码值峰值';
        $('fft-hover').textContent = `${frequency(bin * result.binHz)} · ${(result.amplitudes[bin] * multiplier).toFixed(unit === 'v' ? 7 : 4)} ${label} · ${result.dbfs[bin].toFixed(2)} dBFS`;
      });
    }
    set(data) { this.data = data; this.draw(); }
    draw() {
      const rect = this.canvas.getBoundingClientRect(); if (!rect.width || !rect.height) return;
      const dpr = root.devicePixelRatio || 1, width = rect.width, height = rect.height;
      this.canvas.width = Math.round(width * dpr); this.canvas.height = Math.round(height * dpr);
      const ctx = this.canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!this.data) return;
      const { result, min, max, unit, multiplier, yMode, manualMin, manualMax } = this.data;
      const left = 65, right = width - 20, top = 30, bottom = height - 40;
      const start = Math.max(0, Math.ceil(min / result.binHz)), end = Math.min(result.amplitudes.length - 1, Math.floor(max / result.binHz));
      let peak = unit === 'dbfs' ? -300 : 0;
      for (let k = start; k <= end; k++) peak = Math.max(peak, unit === 'dbfs' ? result.dbfs[k] : result.amplitudes[k] * multiplier);
      let ymax = unit === 'dbfs' ? Math.max(-140, Math.ceil(peak / 10) * 10) : Math.max(1e-9, peak * 1.12);
      let ymin = unit === 'dbfs' ? ymax - 120 : 0;
      if (yMode === 'full') { ymin = unit === 'dbfs' ? -120 : 0; ymax = unit === 'dbfs' ? 0 : result.fullScale * multiplier; }
      if (yMode === 'manual') { ymin = manualMin; ymax = manualMax; }
      else { $('fft-y-min').value = Number(ymin.toPrecision(9)); $('fft-y-max').value = Number(ymax.toPrecision(9)); }
      const x = hz => left + (hz - min) * (right - left) / (max - min);
      const y = value => bottom - (Math.max(ymin, value) - ymin) * (bottom - top) / (ymax - ymin);
      ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.fillStyle = '#9baec4';
      ctx.textAlign = 'left'; ctx.fillText(unit === 'dbfs' ? 'dBFS · 单边幅度谱' : unit === 'mv' ? 'ADC 端 mV · 峰值谱' : unit === 'v' ? 'ADC 端 V · 峰值谱' : '码值 · 峰值谱', left, 17);
      for (let t = 0; t <= 4; t++) {
        const value = ymax - (ymax - ymin) * t / 4, yy = top + (bottom - top) * t / 4;
        ctx.strokeStyle = '#233449'; ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
        ctx.textAlign = 'right'; ctx.fillText(Number(value.toPrecision(4)).toString(), left - 8, yy + 4);
      }
      const ticks = width < 500 ? 2 : 4;
      for (let t = 0; t <= ticks; t++) {
        const hz = min + (max - min) * t / ticks;
        ctx.textAlign = 'center'; ctx.fillText(Number((hz / 1000).toPrecision(5)).toString(), x(hz), height - 19);
      }
      ctx.textAlign = 'right'; ctx.fillText('频率 / kHz', right, height - 2);
      ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
      ctx.strokeStyle = '#78aefb'; ctx.lineWidth = 1.2; ctx.beginPath();
      // 每列取最大谱幅，宽频段下保留窄峰，频点 CSV 仍保留完整计算结果。
      const step = Math.max(1, Math.ceil((end - start + 1) / (right - left))); let connected = false;
      for (let k = start; k <= end; k += step) {
        let best = k;
        for (let j = k + 1; j <= Math.min(end, k + step - 1); j++) if (result.amplitudes[j] > result.amplitudes[best]) best = j;
        const value = unit === 'dbfs' ? result.dbfs[best] : result.amplitudes[best] * multiplier;
        if (connected) ctx.lineTo(x(best * result.binHz), y(value)); else ctx.moveTo(x(best * result.binHz), y(value));
        connected = true;
      }
      ctx.stroke();
      if (result.target && result.target.hz >= min && result.target.hz <= max) {
        ctx.strokeStyle = '#ffb363'; ctx.setLineDash([5, 4]); ctx.beginPath();
        ctx.moveTo(x(result.target.hz), top); ctx.lineTo(x(result.target.hz), bottom); ctx.stroke(); ctx.setLineDash([]);
      }
      const strongest = result.peaks[0];
      if (strongest && strongest.hz >= min && strongest.hz <= max) {
        ctx.fillStyle = '#52dcc8'; ctx.beginPath();
        ctx.arc(x(strongest.hz), y(unit === 'dbfs' ? strongest.dbfs : strongest.amplitude * multiplier), 4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
  }

  class Panel {
    constructor() {
      this.context = null; this.cache = null; this.result = null;
      this.plot = new SpectrumPlot($('fft-canvas'));
      for (const id of ['fft-scope', 'fft-size', 'fft-window', 'fft-remove-dc', 'fft-component', 'fft-reference', 'fft-x-min', 'fft-x-max', 'fft-y-mode', 'fft-y-min', 'fft-y-max']) {
        $(id).addEventListener('change', () => this.update(this.context));
      }
      $('fft-unit').addEventListener('change', () => { $('fft-y-mode').value = 'auto'; this.update(this.context); });
      $('fft-full-range').addEventListener('click', () => { $('fft-x-min').value = $('fft-x-max').value = '0'; this.update(this.context); });
      $('fft-reference-range').addEventListener('click', () => {
        if (!this.result?.target) return;
        const center = this.result.target.hz, half = Math.max(this.result.recordHz * 8, center * .2);
        $('fft-x-min').value = Math.max(0, (center - half) / 1000).toFixed(3);
        $('fft-x-max').value = Math.min(this.result.sampleRate / 2, center + half) / 1000;
        this.update(this.context);
      });
      $('fft-export').addEventListener('click', () => {
        if (!this.result) return;
        const url = URL.createObjectURL(new Blob([N6Spectrum.csv(this.result)], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a'); link.href = url;
        link.download = `FFT_CH${this.context.channel + 1}_${this.result.count}_samples.csv`;
        document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      });
    }
    update(context) {
      this.context = context;
      if (!context?.frame) return;
      const { frame, channel, rate, start, count, fullScaleVpp } = context, raw = frame.kind === 'raw';
      const yMode = $('fft-y-mode').value, manualMin = Number($('fft-y-min').value), manualMax = Number($('fft-y-max').value);
      $('fft-y-min').disabled = $('fft-y-max').disabled = yMode !== 'manual';
      $('fft-component-field').hidden = raw;
      for (const value of ['mv', 'v']) $('fft-unit').querySelector(`[value="${value}"]`).disabled = !raw;
      if (!raw && ['mv', 'v'].includes($('fft-unit').value)) $('fft-unit').value = 'dbfs';
      $('fft-title').textContent = `FFT 频谱 · CH${channel + 1}${raw ? ' ADC' : ` ${$('fft-component').value.toUpperCase()}`}`;
      try {
        if (yMode === 'manual' && (!$('fft-y-min').value || !$('fft-y-max').value || !Number.isFinite(manualMin)
          || !Number.isFinite(manualMax) || manualMin >= manualMax || !Number.isFinite(manualMax - manualMin))) throw new Error('FFT Y 轴范围无效：最小值必须小于最大值。');
        const reference = Number($('fft-reference').value), limit = Number($('fft-size').value);
        if (!Number.isFinite(reference) || reference < 0) throw new Error('参考频率应为非负数；填 0 可关闭参考线。');
        const visible = $('fft-scope').value === 'visible', begin = visible ? start : 0, length = visible ? count : frame.groups;
        const key = [channel, rate, begin, length, limit, $('fft-window').value, $('fft-remove-dc').checked, $('fft-component').value, reference].join('|');
        if (!this.cache || this.cache.frame !== frame || this.cache.key !== key) {
          const selected = N6Spectrum.frameSamples(frame, channel, begin, length, limit, $('fft-component').value);
          const result = N6Spectrum.analyze(selected.samples, { sampleRate: rate, window: $('fft-window').value,
            removeDC: $('fft-remove-dc').checked, fullScale: selected.fullScale, targetHz: reference * 1000 });
          this.cache = { frame, key, selected, result };
        }
        const { selected, result } = this.cache; this.result = result;
        const min = Number($('fft-x-min').value) * 1000, requestedMax = Number($('fft-x-max').value) * 1000;
        const max = requestedMax === 0 ? rate / 2 : Math.min(rate / 2, requestedMax);
        if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max <= min) throw new Error('频率范围无效：下限需小于上限，且不能超出采样率的一半。');
        $('fft-results').hidden = false; $('fft-error').hidden = true; $('fft-export').disabled = false;
        $('fft-reference-range').disabled = !result.target;
        const peak = result.peaks[0];
        $('fft-peak').textContent = peak ? frequency(peak.hz) : '无明显交流峰';
        $('fft-points').textContent = `${result.count.toLocaleString('en-US')} / ${result.size.toLocaleString('en-US')}`;
        $('fft-spacing').textContent = `${result.binHz.toFixed(3)} Hz`;
        $('fft-target').textContent = result.target ? `${result.target.dbfs.toFixed(2)} dBFS` : reference ? '超出 Nyquist 范围' : '已关闭';
        $('fft-target-label').textContent = reference ? `${reference} kHz 处幅度` : '参考频率';
        const source = raw ? 'ADC' : `${$('fft-component').value.toUpperCase()} 实数分量，非复数基带谱`;
        const warnings = [];
        if (selected.excluded) warnings.push(`选取最长连续有效段，排除 ${selected.excluded} 组`);
        if (selected.capped) warnings.push(`点数上限截取前 ${selected.used} 点，未降低采样率`);
        $('fft-description').textContent = `${source} · 起始组 ${selected.start} · 时长 ${(result.duration * 1e6).toFixed(3)} μs · 记录倒数 ${result.recordHz.toFixed(3)} Hz${warnings.length ? ' · ' + warnings.join('；') : ''}`;
        $('fft-assessment').textContent = result.target && peak && Math.abs(peak.hz - result.target.hz) > result.recordHz * 2
          ? `最强峰与参考 ${frequency(result.target.hz)} 不同。参考线只用于对照，不会改变测量结果。`
          : '最强峰是所选数据中的最大交流谱峰，不一定等于信号源基频。';
        const body = $('fft-peaks'); body.replaceChildren();
        result.peaks.slice(0, 5).forEach((p, index) => {
          const tr = document.createElement('tr');
          [index + 1, frequency(p.hz), `${p.dbfs.toFixed(2)} dBFS`, `${(p.dbfs - peak.dbfs).toFixed(2)} dB`, p.amplitude.toFixed(3)].forEach(value => {
            const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
          }); body.appendChild(tr);
        });
        if (!result.peaks.length) { const tr = document.createElement('tr'), td = document.createElement('td'); td.colSpan = 5; td.textContent = '没有超过数值噪声阈值的交流谱峰'; tr.appendChild(td); body.appendChild(tr); }
        this.plot.set({ result, min, max, unit: $('fft-unit').value, yMode, manualMin, manualMax,
          multiplier: raw && ['mv', 'v'].includes($('fft-unit').value)
            ? fullScaleVpp * ($('fft-unit').value === 'mv' ? 1000 : 1) / 16384 : 1 });
      } catch (error) {
        this.result = null; $('fft-results').hidden = true; $('fft-export').disabled = true;
        $('fft-error').hidden = false; $('fft-error').textContent = error.message;
      }
    }
  }
  root.N6SpectrumPanel = { Panel };
})(globalThis);
