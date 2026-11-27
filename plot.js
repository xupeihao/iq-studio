/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';
  const C = { grid: '#233449', text: '#94a9c0', i: '#52dcc8', q: '#ffb363', blank: '#a1783633', cursor: '#e2edf5' };

  // 曲线密度超过像素宽度时绘制每列真实最小/最大值，保留尖峰；统计和导出始终使用全量数据。
  function seriesPoints(frame, channel, component, start, count, width, amplitude, showBlank, scale = 1) {
    const buckets = [], perBucket = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(width))));
    for (let g = start; g < start + count; g += perBucket) {
      let min = Infinity, max = -Infinity;
      for (let n = g; n < Math.min(start + count, g + perBucket); n++) {
        if (frame.blank[n] && !showBlank) continue;
        const at = n * 8 + channel * 2;
        const value = frame.kind === 'raw' ? frame.adc[n * frame.channels + channel] * scale
          : amplitude ? Math.hypot(frame.iq[at], frame.iq[at + 1]) : frame.iq[at + component];
        min = Math.min(min, value); max = Math.max(max, value);
      }
      buckets.push({ group: g, min, max, dense: perBucket > 1 });
    }
    return buckets;
  }

  class Plot {
    constructor(canvas, onRange, onHover) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.onRange = onRange; this.onHover = onHover; this.options = null; this.hover = null;
      this.drag = null;
      this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(canvas);
      canvas.addEventListener('wheel', event => {
        if (!this.options) return;
        event.preventDefault();
        const { start, count } = this.options, bounds = canvas.getBoundingClientRect();
        const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left - 54) / Math.max(1, bounds.width - 74)));
        const next = Math.max(1, Math.round(count * (event.deltaY > 0 ? 1.35 : 0.74)));
        this.onRange(start + Math.round((count - next) * fraction), next);
      }, { passive: false });
      canvas.addEventListener('pointerdown', event => {
        if (!this.options || event.button !== 0) return;
        this.drag = { x: event.clientX, start: this.options.start, count: this.options.count };
        canvas.setPointerCapture(event.pointerId);
      });
      canvas.addEventListener('pointermove', event => {
        if (!this.options) return;
        const rect = canvas.getBoundingClientRect(), pw = Math.max(1, rect.width - 74);
        if (this.drag) this.onRange(this.drag.start - Math.round((event.clientX - this.drag.x) * this.drag.count / pw), this.drag.count);
        const g = this.options.start + Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left - 54) / pw)) * (this.options.count - 1));
        this.hover = g;
        const { frame, channel } = this.options, at = g * 8 + channel * 2;
        this.onHover(frame.kind === 'raw'
          ? { group: g, channel, value: frame.adc[g * frame.channels + channel], blank: frame.blank[g] }
          : { group: g, channel, i: frame.iq[at], q: frame.iq[at + 1], blank: frame.blank[g] });
        this.draw();
      });
      canvas.addEventListener('pointerup', () => { this.drag = null; });
      canvas.addEventListener('pointercancel', () => { this.drag = null; });
      canvas.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = null; this.draw(); } });
    }
    set(options) { this.options = options; this.hover = null; this.draw(); }
    dispose() { this.observer.disconnect(); }
    draw() {
      const canvas = this.canvas, rect = canvas.getBoundingClientRect(), dpr = root.devicePixelRatio || 1;
      if (!rect.width || !rect.height) return;
      const width = rect.width, height = rect.height;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      }
      const ctx = this.ctx; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
      const left = width < 420 ? 47 : 54, right = 18, top = 33, bottom = 41;
      const pw = width - left - right, ph = height - top - bottom;
      if (!this.options) { this.grid(ctx, width, height, left, right, top, bottom, [-12, 12]); return; }
      const o = this.options, { frame, channel, start, count, amplitude, domain } = o;
      const x = g => count === 1 ? left + pw / 2 : left + (g - start) * pw / (count - 1);
      const y = value => top + (domain[1] - value) * ph / (domain[1] - domain[0]);
      this.grid(ctx, width, height, left, right, top, bottom, domain);
      ctx.fillStyle = '#c8dae9'; ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'left';
      const raw = frame.kind === 'raw';
      ctx.fillText(`CH${channel + 1} · ${raw ? 'ADC' : amplitude ? '幅度' : 'I / Q'}`, left, 18);
      ctx.fillStyle = C.text; ctx.textAlign = 'right'; ctx.fillText(o.unit || '整数码值', width - right, 18);
      const ticks = width < 420 ? 2 : 4;
      let previousGroup = -1;
      for (let i = 0; i <= ticks; i++) {
        const g = start + Math.round((count - 1) * i / ticks);
        if (g === previousGroup) continue;
        previousGroup = g;
        ctx.textAlign = 'center'; ctx.fillText(o.time ? (g * 1000 / o.rate).toFixed(3) : String(g), x(g), height - 20);
      }
      ctx.textAlign = 'right'; ctx.fillText(o.time ? '时间 / ms' : '组序号', width - right, height - 4);
      ctx.save(); ctx.beginPath(); ctx.rect(left, top, pw, ph); ctx.clip();
      if (o.showBlank) {
        ctx.fillStyle = C.blank;
        for (let g = start; g < start + count; g++) if (frame.blank[g]) ctx.fillRect(x(g), top, Math.max(1, pw / count), ph);
      }
      for (let c = 0; c < (raw || amplitude ? 1 : 2); c++) {
        const points = seriesPoints(frame, channel, c, start, count, pw, amplitude, o.showBlank, o.scale || 1);
        ctx.strokeStyle = c ? C.q : C.i; ctx.lineWidth = 1.15; ctx.setLineDash(c ? [4, 2] : []);
        ctx.beginPath(); let connected = false;
        for (const point of points) {
          if (!Number.isFinite(point.min)) { connected = false; continue; }
          if (point.dense) { ctx.moveTo(x(point.group), y(point.min)); ctx.lineTo(x(point.group), y(point.max)); }
          else { if (connected) ctx.lineTo(x(point.group), y(point.min)); else ctx.moveTo(x(point.group), y(point.min)); connected = true; }
        }
        ctx.stroke();
        if (count === 1 && Number.isFinite(points[0].min)) { ctx.fillStyle = c ? C.q : C.i; ctx.beginPath(); ctx.arc(x(start), y(points[0].min), 3, 0, Math.PI * 2); ctx.fill(); }
      }
      if (this.hover !== null && this.hover >= start && this.hover < start + count) {
        ctx.strokeStyle = C.cursor; ctx.lineWidth = .75; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(x(this.hover), top); ctx.lineTo(x(this.hover), top + ph); ctx.stroke();
      }
      ctx.restore(); ctx.setLineDash([]);
    }
    grid(ctx, width, height, left, right, top, bottom, domain) {
      const ph = height - top - bottom;
      ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) {
        const yy = top + i * ph / 4, value = domain[1] - i * (domain[1] - domain[0]) / 4;
        ctx.strokeStyle = C.grid; ctx.lineWidth = .7; ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(width - right, yy); ctx.stroke();
        ctx.fillStyle = C.text; ctx.fillText(Number(value.toPrecision(4)).toString(), left - 9, yy + 4);
      }
    }
  }
  root.IQPlot = { Plot, seriesPoints };
  if (typeof module !== 'undefined' && module.exports) module.exports = { seriesPoints };
})(globalThis);
