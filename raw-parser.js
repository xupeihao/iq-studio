/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';
  const iqParser = typeof module !== 'undefined' && module.exports ? require('./parser.js') : root.N6IQ;

  function options(value = {}) {
    const result = { channels: 4, container: 'bare', layout: 'interleaved', encoding: 'signed16',
      endian: 'little', skipHead: 0, skipTail: 0, expectedGroups: 0, ...value };
    if (![1, 2, 4, 8].includes(result.channels)) throw new Error('RAW 通道数应为 1、2、4 或 8。');
    for (const [key, choices] of Object.entries({ container: ['bare', 'v1'], layout: ['interleaved', 'planar'],
      encoding: ['signed16', 'low14', 'high14', 'offset14'], endian: ['little', 'big'] })) {
      if (!choices.includes(result[key])) throw new Error(`RAW ${key} 配置无效。`);
    }
    for (const key of ['skipHead', 'skipTail', 'expectedGroups']) {
      if (!Number.isSafeInteger(result[key]) || result[key] < 0) throw new Error('跳过字节和预期组数必须为非负整数。');
    }
    if (result.container === 'v1' && (result.layout !== 'interleaved' || result.skipHead || result.skipTail)) {
      throw new Error('V1 外壳按组交织，不能再设置头尾跳过字节。');
    }
    return result;
  }

  // AFE 当前为 14 位补码。把传输字转换回同一量纲的 -8192～8191，绝不补零修复缺失数据。
  function decodeWord(word, encoding) {
    if (encoding === 'signed16') {
      const value = word & 0x8000 ? word - 0x10000 : word;
      if (value < -8192 || value > 8191) throw new Error('int16 样本超出 14 位范围，请检查位对齐、大小端或是否混入帧头/IQ 数据。');
      return value;
    }
    const value = encoding === 'high14' ? word >>> 2 : word & 0x3fff;
    if (encoding === 'offset14') return value - 8192;
    return value & 0x2000 ? value - 16384 : value;
  }

  function statistics(adc, blank, groups, channels) {
    const stats = Array.from({ length: channels }, () => ({ min: Infinity, max: -Infinity,
      mean: 0, rms: null, acRms: null, railCount: 0, sumSquares: 0, m2: 0 }));
    let valid = 0, firstValid = -1;
    for (let g = 0; g < groups; g++) {
      if (blank[g]) continue;
      valid++;
      if (firstValid < 0) firstValid = g;
      for (let c = 0; c < channels; c++) {
        const value = adc[g * channels + c], s = stats[c], delta = value - s.mean;
        s.min = Math.min(s.min, value); s.max = Math.max(s.max, value);
        s.mean += delta / valid; s.m2 += delta * (value - s.mean);
        s.sumSquares += value * value; s.railCount += value === -8192 || value === 8191 ? 1 : 0;
      }
    }
    stats.forEach(s => {
      if (valid) { s.rms = Math.sqrt(s.sumSquares / valid); s.acRms = Math.sqrt(Math.max(0, s.m2 / valid)); }
      else s.mean = s.min = s.max = null;
      delete s.m2; delete s.sumSquares;
    });
    return { stats, valid, firstValid, blankCount: groups - valid };
  }

  function makeFrame(bytes, config, groupCount, payloadOffset, groupStride, statusBytes, ping, quality, framed) {
    const { channels, endian, encoding, layout } = config;
    if (!groupCount) throw new Error('RAW 数据为空，没有 ADC 样本。');
    if (config.expectedGroups && groupCount !== config.expectedGroups) {
      throw new Error(`RAW 预期 ${config.expectedGroups} 组，实际 ${groupCount} 组。`);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const adc = new Int16Array(groupCount * channels), blank = new Uint8Array(groupCount);
    for (let g = 0; g < groupCount; g++) {
      if (statusBytes) {
        const status = view.getUint32(payloadOffset + g * groupStride, true);
        if (status & ~1) throw new Error(`RAW 第 ${g} 组的状态字段非法。`);
        blank[g] = status & 1;
      }
      for (let c = 0; c < channels; c++) {
        const offset = layout === 'planar' ? payloadOffset + (c * groupCount + g) * 2
          : payloadOffset + g * groupStride + statusBytes + c * 2;
        adc[g * channels + c] = decodeWord(view.getUint16(offset, endian === 'little'), encoding);
      }
    }
    return { kind: 'raw', channels, groups: groupCount, bytes: bytes.length, ping, quality, framed,
      adc, blank, raw: bytes.slice(), config, ...statistics(adc, blank, groupCount, channels) };
  }

  // 此 RAW 外壳是可选的联调格式，不自动推断 FPGA 已实现它。头尾字段沿用当前 V1，组载荷改为 C 个 ADC 样本。
  function parseBytes(input, settings) {
    const config = options(settings), bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!bytes.length || bytes.length > 64 * 1024 * 1024) throw new Error('RAW 文件为空或超过 64 MiB。');
    const stride = config.channels * 2;
    if (config.container === 'bare') {
      const length = bytes.length - config.skipHead - config.skipTail;
      if (length <= 0 || length % stride) throw new Error(`RAW 数据区应是 ${stride} 字节的整数倍，请检查通道数、头尾和缺包。`);
      return [makeFrame(bytes, config, length / stride, config.skipHead, stride, 0, null, null, false)];
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), frames = [];
    for (let offset = 0; offset < bytes.length;) {
      if (frames.length >= 64) throw new Error('一次最多读取 64 个 RAW 帧。');
      if (bytes.length - offset < 16 || view.getUint16(offset, true) !== 0x394d || view.getUint16(offset + 2, true) !== 1
        || view.getUint16(offset + 14, true) !== 0) throw new Error(`偏移 ${offset} 处没有完整的 V1 外壳帧头。`);
      const ping = view.getUint32(offset + 4, true), groups = view.getUint32(offset + 10, true);
      const length = 24 + groups * (stride + 4);
      if (!groups || length > bytes.length - offset) throw new Error(`RAW PING ${ping} 长度不足，应有 ${length} 字节。`);
      const footer = offset + length - 8, quality = view.getUint16(footer + 6, true);
      if (view.getUint16(footer, true) !== 0x454e || view.getUint32(footer + 2, true) !== groups || (quality & ~4)) {
        throw new Error(`RAW PING ${ping} 的帧尾、组数或异常标志不正确。`);
      }
      frames.push(makeFrame(bytes.subarray(offset, offset + length), config, groups, 16, stride + 4, 4, ping, quality, true));
      offset += length;
    }
    return frames;
  }

  function parse(input, filename, settings) {
    const decoded = /\.bin$/i.test(filename) ? { bytes: new Uint8Array(input), peer: '' } : iqParser.readText(String(input));
    return { frames: parseBytes(decoded.bytes, settings), peer: decoded.peer, sourceBytes: decoded.bytes.length };
  }

  function millivolts(code, fullScaleVpp) {
    if (!Number.isFinite(fullScaleVpp) || fullScaleVpp <= 0 || fullScaleVpp > 100) throw new Error('ADC 满量程应为 0～100 Vpp 之间的正数。');
    return code * (fullScaleVpp * 1000 / 16384);
  }

  function csv(frame) {
    const lines = ['group,blank,' + Array.from({ length: frame.channels }, (_, c) => `ADC${c + 1}`).join(',')];
    for (let g = 0; g < frame.groups; g++) lines.push(`${g},${frame.blank[g]},${frame.adc.subarray(g * frame.channels, (g + 1) * frame.channels).join(',')}`);
    return '\uFEFF' + lines.join('\r\n');
  }

  function demo(settings) {
    const config = options(settings), groups = 4096, bytes = new Uint8Array(groups * config.channels * 2), view = new DataView(bytes.buffer);
    // 演示只生成清楚标记的 int16 小端交织信号，避免假装模拟与任意原始格式一致。
    for (let g = 0; g < groups; g++) for (let c = 0; c < config.channels; c++) {
      view.setInt16((g * config.channels + c) * 2, Math.round(1800 * Math.sin(g * 2 * Math.PI / 48 + c * .4)), true);
    }
    return { frames: parseBytes(bytes, { channels: config.channels }), peer: '', sourceBytes: bytes.length };
  }
  const api = { parse, parseBytes, decodeWord, millivolts, csv, demo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.N6Raw = api;
})(globalThis);
