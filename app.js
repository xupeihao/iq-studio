/**
 * @File:
 * @Description:
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { frames: [], frame: null, name: '', peer: '', demo: false, channel: 0,
    compare: false, start: 0, count: 4000, showBlank: false, amplitude: false,
    time: false, rate: 500000, yMode: 'auto', yMin: -12, yMax: 12,
    input: null, rawUnit: 'code', fullScale: 2.4 };
  let plots = [], drawPending = false, importGeneration = 0;
  const number = value => value.toLocaleString('en-US');
  const fixed = (value, digits = 3) => value === null ? '—' : value.toFixed(digits);
  const isRaw = () => state.frame?.kind === 'raw';
  const channelCount = () => isRaw() ? state.frame.channels : 4;
  const scale = () => isRaw() && state.rawUnit !== 'code' ? N6Raw.millivolts(1, state.fullScale) / (state.rawUnit === 'v' ? 1000 : 1) : 1;
  const unit = () => isRaw() && state.rawUnit !== 'code' ? `ADC 端等效 ${state.rawUnit === 'v' ? 'V' : 'mV'}` : '整数码值';
  const channels = () => Array.from({ length: channelCount() }, (_, c) => c);
  const spectrum = new N6SpectrumPanel.Panel();

  function tableRow(element, values, tag = 'td') {
    element.replaceChildren(...values.map(value => {
      const cell = document.createElement(tag); cell.textContent = value; return cell;
    }));
  }

  // 传输格式与显示设置分开：修改格式后由按钮重新解析，避免悄悄把已载入的 IQ 当成 RAW。
  function rawOptions() {
    return { channels: Number($('raw-channels').value), container: $('raw-container').value,
      encoding: $('raw-encoding').value, endian: $('raw-endian').value, layout: $('raw-layout').value,
      skipHead: Number($('raw-head').value), skipTail: Number($('raw-tail').value),
      expectedGroups: Number($('raw-expected').value) };
  }

  function formatControls() {
    const raw = $('data-mode').value === 'raw', framed = $('raw-container').value === 'v1';
    $('raw-settings').hidden = !raw;
    ['raw-layout', 'raw-head', 'raw-tail'].forEach(id => $(id).disabled = framed);
    if (framed) { $('raw-layout').value = 'interleaved'; $('raw-head').value = $('raw-tail').value = '0'; }
  }

  function renderChannels() {
    if (state.channel >= channelCount()) state.channel = 0;
    $('channel-picker').replaceChildren(...channels().map(channel => {
      const button = document.createElement('button'); button.dataset.channel = channel;
      button.textContent = `CH${channel + 1}`; button.classList.toggle('selected', channel === state.channel);
      button.setAttribute('aria-pressed', String(channel === state.channel)); return button;
    }));
  }

  function message(text, error) {
    const el = $('message'); el.hidden = !text; el.classList.toggle('error', Boolean(error));
    el.setAttribute('role', error ? 'alert' : 'status'); el.textContent = text;
  }

  function firstGroup() { return state.frame && !state.showBlank && state.frame.firstValid >= 0 ? state.frame.firstValid : 0; }
  function setRange(start, count) {
    if (!state.frame) return;
    const first = firstGroup(), available = state.frame.groups - first;
    state.count = Math.max(1, Math.min(available, Math.round(count)));
    state.start = Math.max(first, Math.min(state.frame.groups - state.count, Math.round(start)));
    requestDraw();
  }

  function autoDomain(channels) {
    if (state.yMode === 'manual') return [state.yMin, state.yMax];
    if (state.yMode === 'full') {
      if (isRaw()) return [-8192 * scale(), 8191 * scale()];
      return state.amplitude ? [0, Math.SQRT2 * 32768] : [-32768, 32767];
    }
    const frame = state.frame; let peak = 0;
    for (let g = state.start; g < state.start + state.count; g++) {
      if (frame.blank[g] && !state.showBlank) continue;
      for (const c of channels) {
        if (isRaw()) peak = Math.max(peak, Math.abs(frame.adc[g * frame.channels + c] * scale()));
        else {
          const i = frame.iq[g * 8 + c * 2], q = frame.iq[g * 8 + c * 2 + 1];
          peak = Math.max(peak, state.amplitude ? Math.hypot(i, q) : Math.max(Math.abs(i), Math.abs(q)));
        }
      }
    }
    const base = Math.max(isRaw() ? scale() : 1, peak * 1.12), magnitude = 10 ** Math.floor(Math.log10(base));
    const limit = Math.ceil(base / magnitude * 5) * magnitude / 5;
    return !isRaw() && state.amplitude ? [0, limit] : [-limit, limit];
  }

  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => { drawPending = false; draw(); });
  }

  function hover(info) {
    const time = state.time ? ` · ${(info.group * 1000 / state.rate).toFixed(3)} ms` : '';
    const values = isRaw() ? `ADC ${info.value}${state.rawUnit !== 'code' ? ` · ${(info.value * scale()).toFixed(state.rawUnit === 'v' ? 7 : 4)} ${state.rawUnit === 'v' ? 'V' : 'mV'}` : ''}`
      : `I ${info.i} · Q ${info.q} · 幅度 ${Math.hypot(info.i, info.q).toFixed(3)}`;
    $('hover-readout').textContent = `CH${info.channel + 1} · 组 ${number(info.group)}${time} · ${values}${info.blank ? ' · BLANK 预热无效' : ''}`;
  }

  function createPlots() {
    plots.forEach(plot => plot.dispose()); plots = [];
    const container = $('plots'); container.replaceChildren(); container.classList.toggle('compare', state.compare);
    const visible = state.compare ? channels() : [state.channel];
    for (const channel of visible) {
      const wrap = document.createElement('div'); wrap.className = 'plot-wrap';
      const canvas = document.createElement('canvas'); canvas.setAttribute('aria-label', `CH${channel + 1} ${isRaw() ? 'ADC' : state.amplitude ? '幅度' : 'I/Q'} 波形`);
      wrap.appendChild(canvas); container.appendChild(wrap);
      const plot = new IQPlot.Plot(canvas, setRange, hover); plot.channel = channel; plots.push(plot);
    }
  }

  function renderMeasurement() {
    const full = $('pp-scope').value === 'full';
    const start = full ? 0 : state.start, count = full ? state.frame.groups : state.count;
    const visible = state.compare ? channels() : [state.channel], cards = [];
    const voltage = isRaw() && state.rawUnit !== 'code';
    const valueUnit = voltage ? state.rawUnit === 'v' ? 'V' : 'mV' : '码';
    const ppUnit = voltage ? `${valueUnit}pp` : '码';
    const format = value => value === null ? '—' : !voltage && Number.isInteger(value) ? number(value)
      : (value * scale()).toFixed(voltage ? state.rawUnit === 'v' ? 6 : 3 : 3);
    for (const channel of visible) {
      const measured = N6Measure.range(state.frame, channel, start, count, !isRaw() && state.amplitude);
      for (const curve of measured.curves) {
        const card = document.createElement('article'); card.className = 'pp-card';
        card.dataset.ppChannel = channel; card.dataset.curve = curve.name;
        const title = document.createElement('span'); title.textContent = `CH${channel + 1} · ${curve.name}${curve.name === '幅度' ? '峰峰差' : '峰峰值'}`;
        const value = document.createElement('strong'); value.className = 'pp-value'; value.textContent = curve.pp === null ? '—' : `${format(curve.pp)} ${ppUnit}`;
        const extrema = document.createElement('p'); extrema.className = 'pp-extrema';
        extrema.textContent = curve.min === null ? '无有效采样点' : `最大 ${format(curve.max)} ${valueUnit} · 最小 ${format(curve.min)} ${valueUnit}`;
        const points = document.createElement('small'); points.textContent = `有效点 ${number(measured.valid)} / ${number(measured.count)}`;
        card.append(title, value, extrema, points); cards.push(card);
      }
    }
    $('pp-readouts').replaceChildren(...cards);
    $('pp-note').textContent = `${full ? '整帧' : '当前窗口'}：组 ${number(start)}～${number(start + count - 1)}。排除 BLANK，测量不受 Y 轴裁剪影响。${voltage ? '电压为 ADC 端等效值，未补偿前级增益。' : ''}`;
  }

  function draw() {
    if (!state.frame) return;
    renderMeasurement();
    const domain = autoDomain(plots.map(plot => plot.channel));
    plots.forEach(plot => plot.set({ frame: state.frame, channel: plot.channel,
      start: state.start, count: state.count, amplitude: !isRaw() && state.amplitude, domain,
      showBlank: state.showBlank, time: state.time, rate: state.rate, scale: scale(), unit: unit() }));
    $('range-start').value = state.start; $('range-start').min = firstGroup();
    $('range-start').max = state.frame.groups - 1;
    $('range-count').value = state.count; $('range-count').max = state.frame.groups - firstGroup();
    $('pan-range').min = firstGroup(); $('pan-range').max = state.frame.groups - state.count; $('pan-range').value = state.start;
    $('pan-range').disabled = state.count >= state.frame.groups - firstGroup();
    $('range-description').textContent = `${number(state.start)}–${number(state.start + state.count - 1)} / ${number(state.frame.groups)} 组`;
    $('plot-title').textContent = `${state.compare ? `${channelCount()} 通道` : `CH${state.channel + 1}`} · ${isRaw() ? '原始 ADC' : state.amplitude ? 'I/Q 幅度' : 'I / Q'}`;
    $('plot-description').textContent = `${state.time ? '时间轴按手动采样率换算' : '横轴为组序号'} · 纵轴为${unit()}`;
    $('legend-i-label').textContent = isRaw() ? 'ADC 实线' : state.amplitude ? '幅度' : 'I 实线';
    $('legend-q-label').hidden = isRaw() || state.amplitude;
    document.querySelector('.legend-q').hidden = isRaw() || state.amplitude;
    if (state.yMode !== 'manual') { $('y-min').value = domain[0]; $('y-max').value = domain[1]; }
    if (document.querySelector('.data-details').open) renderData();
    spectrum.update({ frame: state.frame, channel: state.channel, start: state.start,
      count: state.count, rate: state.rate, fullScaleVpp: state.fullScale });
  }

  function renderStats() {
    const frame = state.frame, body = $('stats-body'); body.replaceChildren();
    const voltageUnit = state.rawUnit === 'v' ? 'V' : state.rawUnit === 'mv' ? 'mV' : '码';
    const ppUnit = state.rawUnit === 'code' ? '码' : `${voltageUnit}pp`;
    const digits = state.rawUnit === 'v' ? 6 : 3;
    const valueText = value => fixed(value === null ? null : value * scale(), digits);
    $('stats-title').textContent = `${channelCount()} 通道统计`;
    $('stats-note').textContent = isRaw() ? `全片段有效组 · ${unit()}；去直流 RMS = 标准差；满量程码点按原始 ±端点统计。`
      : '按全帧有效组计算，始终排除 BLANK 预热数据。';
    tableRow($('stats-head'), isRaw() ? ['通道', `ADC 范围 / ${voltageUnit}`, `均值 / ${voltageUnit}`, `RMS / ${voltageUnit}`, `去直流 RMS / ${voltageUnit}`, `峰峰值 / ${ppUnit}`, '满量程码点']
      : ['通道', 'I 范围', 'Q 范围', 'I 均值', 'Q 均值', 'I RMS', 'Q RMS'], 'th');
    frame.stats.forEach((s, c) => {
      const tr = document.createElement('tr'); tr.classList.toggle('selected', !state.compare && c === state.channel);
      const f = value => value === null ? '—' : state.rawUnit === 'code' ? String(value) : valueText(value);
      const values = isRaw() ? [`CH${c + 1}`, frame.valid ? `${f(s.min)} ～ ${f(s.max)}` : '—',
        valueText(s.mean), valueText(s.rms), valueText(s.acRms), frame.valid ? f(s.max - s.min) : '—', number(s.railCount)]
        : [`CH${c + 1}`, frame.valid ? `${s.iMin} ～ ${s.iMax}` : '—', frame.valid ? `${s.qMin} ～ ${s.qMax}` : '—', fixed(s.iMean), fixed(s.qMean), fixed(s.iRms), fixed(s.qRms)];
      tableRow(tr, values);
      body.appendChild(tr);
    });
  }

  function renderData() {
    if (!state.frame) return;
    const body = $('data-body'); body.replaceChildren();
    $('data-summary').textContent = isRaw() ? '查看当前窗口的原始 ADC 码值' : '查看当前窗口的原始 I/Q 数值';
    tableRow($('data-head'), ['组序号', 'BLANK', ...(isRaw() ? channels().map(c => `ADC${c + 1}`)
      : ['I0', 'Q0', 'I1', 'Q1', 'I2', 'Q2', 'I3', 'Q3'])], 'th');
    const end = Math.min(state.start + state.count, state.start + 100);
    for (let g = state.start; g < end; g++) {
      const tr = document.createElement('tr');
      const values = [g, state.frame.blank[g], ...(isRaw() ? state.frame.adc.subarray(g * channelCount(), (g + 1) * channelCount()) : state.frame.iq.subarray(g * 8, g * 8 + 8))];
      tableRow(tr, values);
      body.appendChild(tr);
    }
  }

  function selectFrame(index) {
    state.frame = state.frames[index]; const frame = state.frame;
    state.start = firstGroup(); state.count = frame.groups - state.start;
    $('frame-select').value = String(index);
    $('page-title').textContent = frame.ping === null ? 'RAW · 原始 ADC 片段' : `PING ${frame.ping} · ${isRaw() ? 'RAW ADC 帧' : '采集帧'}`;
    $('page-subtitle').textContent = `${state.demo ? '模拟演示数据，非设备实测' : state.name} · 第 ${index + 1} / ${state.frames.length} 帧`;
    const unchecked = isRaw() && !frame.framed;
    $('frame-state').textContent = unchecked ? 'RAW 已解析 · 完整性未知' : !frame.valid ? '无有效组' : frame.quality ? '帧完整 · 有饱和标记' : '帧格式完整';
    $('frame-state').className = 'state-badge' + ((unchecked || !frame.valid || frame.quality) ? ' warning' : '');
    $('metric-ping').textContent = frame.ping === null ? '无帧编号' : String(frame.ping).padStart(3, '0');
    $('metric-groups').textContent = `${number(frame.valid)} / ${number(frame.groups)}`;
    $('metric-bytes').textContent = `${number(frame.bytes)} B`;
    $('metric-quality').textContent = `${frame.blankCount} / ${frame.quality === null ? 'SAT 未提供' : frame.quality ? 'SAT=1' : 'SAT=0'}`;
    ['export-bin', 'export-csv', 'range-start', 'range-count'].forEach(id => $(id).disabled = false);
    $('measure-field').hidden = isRaw();
    $('voltage-settings').hidden = !isRaw(); $('blank-field').hidden = unchecked;
    $('compare-view').textContent = isRaw() ? '全部通道' : '四路对比';
    $('rate-label').textContent = isRaw() ? 'ADC 实际采样率 · 组/s' : 'I/Q 采样率 · 组/s';
    $('rate-note').textContent = isRaw() ? '默认 24 MSPS 为当前板级配置；若 FPGA 丢点或抽取，请填写实际输出率。'
      : '采样率为手动设置，V1 帧不携带此字段。当前 N6 测试为 500000 组/s。';
    $('format-footer').textContent = isRaw() ? `RAW · ${frame.channels} 通道 · ${frame.config.encoding} · ${frame.config.endian}-endian`
      : 'FPGA V1 · 四通道 · int16 little-endian';
    $('integrity-footer').textContent = unchecked ? '纯数据无长度、帧号和 CRC，无法判断是否丢包；请核对预期组数。' : '格式与长度检查不等于 CRC 校验；当前协议无 CRC。';
    renderChannels(); createPlots(); renderStats(); renderData(); requestDraw();
    $('hover-readout').textContent = '滚轮缩放横轴 · 按住拖动平移';
  }

  function load(result, name, demo) {
    const previousRaw = isRaw(), nextRaw = result.frames[0].kind === 'raw';
    state.frames = result.frames; state.name = name; state.peer = result.peer; state.demo = demo;
    if (previousRaw !== nextRaw) {
      state.rate = nextRaw ? 24000000 : 500000; $('sample-rate').value = state.rate;
      $('y-mode').value = 'auto'; state.yMode = 'auto'; $('y-min').disabled = $('y-max').disabled = true;
    }
    $('frame-select').replaceChildren(...state.frames.map((frame, index) => new Option(`${frame.ping === null ? 'RAW' : `PING ${frame.ping}`} · ${number(frame.groups)} 组`, String(index))));
    $('frame-select').disabled = false; $('file-name').textContent = name;
    $('source-label').textContent = `${demo ? '模拟数据' : (result.peer || 'BIN / 纯 HEX')} · 共 ${state.frames.length} 帧 · 原始数据 ${number(result.sourceBytes)} B`;
    selectFrame(0);
    message(demo ? '当前为模拟演示。导入你的采集记录后可查看实测波形。'
      : nextRaw ? `RAW 按手动格式载入。${state.frame.framed ? '已核对外壳长度和状态，未做 CRC 校验。' : '只检查整组对齐和码值；无帧壳无法确认整帧收齐。'} CSV 保留 ADC 码值，电压按所设 ADC 满量程换算。`
        : `已载入 ${state.frames.length} 个完整帧。V1 无 CRC，当前仅检查长度、帧头帧尾和状态字段。`, false);
  }

  function reparse() {
    if (!state.input) return;
    try {
      const { content, name } = state.input;
      const result = $('data-mode').value === 'raw' ? N6Raw.parse(content, name, rawOptions()) : N6IQ.parse(content, name);
      load(result, name, false);
    } catch (error) { message(`解析失败：${error.message}${state.frame ? ' 当前保留上一次成功载入的数据。' : ''}`, true); }
  }

  async function importFile(file) {
    if (!file) return;
    const generation = ++importGeneration;
    message(`正在读取 ${file.name} …`, false);
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('文件超过 64 MiB，请分帧保存后导入。');
      const content = /\.bin$/i.test(file.name) ? await file.arrayBuffer() : await file.text();
      if (generation !== importGeneration) return;
      state.input = { content, name: file.name }; $('reparse-button').disabled = false;
      reparse();
    } catch (error) {
      if (generation === importGeneration) message(`导入失败：${error.message}${state.frame ? ' 当前保留上一次成功载入的数据。' : ''}`, true);
    }
    $('file-input').value = '';
  }

  function applyY() {
    const manual = $('y-mode').value === 'manual';
    $('y-min').disabled = $('y-max').disabled = !manual;
    const min = Number($('y-min').value), max = Number($('y-max').value);
    if (manual && (!$('y-min').value || !$('y-max').value || !Number.isFinite(min) || !Number.isFinite(max) || min >= max || !Number.isFinite(max - min))) {
      message('纵轴范围无效：最小值必须小于最大值。', true); return;
    }
    state.yMode = $('y-mode').value; state.yMin = min; state.yMax = max;
    message('', false); requestDraw();
  }

  function download(data, type, extension) {
    if (!state.frame) return;
    const url = URL.createObjectURL(new Blob([data], { type }));
    const link = document.createElement('a'); link.href = url;
    link.download = `${isRaw() ? 'RAW' : 'PING'}_${state.frame.ping ?? 'SEGMENT'}_${state.frame.groups}_groups${state.demo ? '_SIMULATED' : ''}.${extension}`;
    document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  $('import-button').addEventListener('click', () => $('file-input').click());
  $('drop-zone').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', () => importFile($('file-input').files[0]));
  ['dragenter', 'dragover'].forEach(type => $('drop-zone').addEventListener(type, event => { event.preventDefault(); $('drop-zone').classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach(type => $('drop-zone').addEventListener(type, () => $('drop-zone').classList.remove('dragging')));
  $('drop-zone').addEventListener('drop', event => { event.preventDefault(); importFile(event.dataTransfer.files[0]); });
  // 防止拖到页面其他地方时浏览器直接打开日志，离开分析页。
  window.addEventListener('dragover', event => event.preventDefault());
  window.addEventListener('drop', event => { event.preventDefault(); if (event.target !== $('drop-zone') && !$('drop-zone').contains(event.target)) importFile(event.dataTransfer.files[0]); });
  $('demo-button').addEventListener('click', () => {
    ++importGeneration; state.input = null; $('reparse-button').disabled = true;
    if ($('data-mode').value === 'raw') load(N6Raw.demo({ channels: Number($('raw-channels').value) }), '模拟 RAW 正弦演示', true);
    else { const frames = N6IQ.demo(); load({ frames, peer: '', sourceBytes: frames[0].bytes }, '模拟 I/Q 演示', true); }
  });
  $('data-mode').addEventListener('change', formatControls); $('raw-container').addEventListener('change', formatControls);
  $('reparse-button').addEventListener('click', reparse);
  $('frame-select').addEventListener('change', () => selectFrame(Number($('frame-select').value)));
  $('channel-picker').addEventListener('click', event => {
    const button = event.target.closest('[data-channel]'); if (!button) return;
    state.channel = Number(button.dataset.channel);
    document.querySelectorAll('[data-channel]').forEach(item => { const selected = item === button; item.classList.toggle('selected', selected); item.setAttribute('aria-pressed', String(selected)); });
    if (state.frame) { if (!state.compare) createPlots(); renderStats(); requestDraw(); }
  });
  function setLayout(compare) {
    state.compare = compare;
    $('single-view').classList.toggle('active', !compare); $('compare-view').classList.toggle('active', compare);
    $('single-view').setAttribute('aria-pressed', String(!compare)); $('compare-view').setAttribute('aria-pressed', String(compare));
    if (state.frame) { createPlots(); renderStats(); requestDraw(); }
  }
  $('single-view').addEventListener('click', () => setLayout(false)); $('compare-view').addEventListener('click', () => setLayout(true));
  $('measure').addEventListener('change', () => { state.amplitude = $('measure').value === 'amplitude'; requestDraw(); });
  $('show-blank').addEventListener('change', () => { state.showBlank = $('show-blank').checked; if (state.frame) setRange(firstGroup(), state.count); });
  $('pp-scope').addEventListener('change', requestDraw);
  $('x-unit').addEventListener('change', () => { state.time = $('x-unit').value === 'time'; requestDraw(); });
  $('sample-rate').addEventListener('change', () => {
    const rate = Number($('sample-rate').value);
    if (!Number.isFinite(rate) || rate < 1 || rate > 1000000000) { message('采样率应为 1～1000000000 组/s。', true); return; }
    state.rate = rate; requestDraw();
  });
  function voltageControls() {
    const fullScale = Number($('full-scale').value);
    try { N6Raw.millivolts(1, fullScale); }
    catch (error) { message(error.message, true); return; }
    state.fullScale = fullScale; state.rawUnit = $('raw-unit').value;
    $('y-mode').value = 'auto'; state.yMode = 'auto'; $('y-min').disabled = $('y-max').disabled = true;
    if (state.frame) renderStats(); message('', false); requestDraw();
  }
  $('raw-unit').addEventListener('change', voltageControls); $('full-scale').addEventListener('change', voltageControls);
  ['y-mode', 'y-min', 'y-max'].forEach(id => $(id).addEventListener('change', applyY));
  $('range-start').addEventListener('change', () => { if (!$('range-start').value || !Number.isFinite(Number($('range-start').value))) return; setRange(Number($('range-start').value), state.count); });
  $('range-count').addEventListener('change', () => { if (!$('range-count').value || !Number.isFinite(Number($('range-count').value))) return; setRange(state.start, Number($('range-count').value)); });
  $('pan-range').addEventListener('input', () => setRange(Number($('pan-range').value), state.count));
  $('zoom-in').addEventListener('click', () => setRange(state.start + Math.round(state.count / 4), Math.round(state.count / 2)));
  $('zoom-out').addEventListener('click', () => setRange(state.start - Math.round(state.count / 2), state.count * 2));
  $('fit-button').addEventListener('click', () => { if (state.frame) setRange(firstGroup(), state.frame.groups); });
  $('export-bin').addEventListener('click', () => download(state.frame.raw, 'application/octet-stream', 'bin'));
  $('export-csv').addEventListener('click', () => { if (state.frame) download(isRaw() ? N6Raw.csv(state.frame) : N6IQ.csv(state.frame), 'text/csv;charset=utf-8', 'csv'); });
  document.querySelector('.data-details').addEventListener('toggle', renderData);
  // 初始只画坐标网格，不自动用模拟数据冒充采集结果。
  const initial = new IQPlot.Plot($('main-canvas'), setRange, hover); plots.push(initial); initial.draw();
})();
