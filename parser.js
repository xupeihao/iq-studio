/**
 * @File:
 * @Description:
 */
(function (root) {
  'use strict';
  const MAX_GROUPS = 104856;

  function hexBytes(text) {
    const hex = text.replace(/^\uFEFF/, '').replace(/\s/g, '');
    if (!hex || !/^(?:[0-9a-fA-F]{2})+$/.test(hex)) {
      throw new Error('内容不是完整 HEX 字节。请在接收工具中选择 HEX 显示后保存，或导入原始 BIN。');
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  // 按日志事件切开，只拼接同一个来源的 UDP 接收数据，忽略发送指令和普通串口文本。
  function readText(text) {
    if (/字节已裁剪/.test(text)) throw new Error('日志包含“字节已裁剪”，原始数据已经缺失。请使用未裁剪的记录。');
    const events = [...text.matchAll(/^\[[^\]]+\](?:收←◆|发→◇|升级◆)/gm)];
    if (!events.length) return { bytes: hexBytes(text), peer: '' };
    const sources = new Map();
    events.forEach((event, i) => {
      const block = text.slice(event.index, i + 1 < events.length ? events[i + 1].index : text.length);
      const prefix = block.match(/^\[[^\]]+\]收←◆\[([^\]]+)\]\s*/);
      if (!prefix) return;
      const pieces = sources.get(prefix[1]) || [];
      pieces.push(hexBytes(block.slice(prefix[0].length)));
      sources.set(prefix[1], pieces);
    });
    if (!sources.size) throw new Error('未找到带来源地址的 UDP HEX 接收记录。此文件可能只有串口状态日志。');
    // 不猜测多个设备中哪一个是用户要看的，防止悄悄丢掉另一个来源的数据。
    if (sources.size !== 1) throw new Error('日志包含多个网络来源，请先按设备地址分别保存后再导入。');
    const [peer, pieces] = [...sources.entries()][0];
    const bytes = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
    let offset = 0;
    pieces.forEach(piece => { bytes.set(piece, offset); offset += piece.length; });
    return { bytes, peer };
  }

  function emptyStats() {
    return Array.from({ length: 4 }, () => ({
      iMin: 32767, iMax: -32768, qMin: 32767, qMax: -32768,
      iSum: 0, qSum: 0, iSquares: 0, qSquares: 0,
      iMean: null, qMean: null, iRms: null, qRms: null,
    }));
  }

  // 严格解析顺序拼接的四通道 V1 帧。缺数据时报错，不扫描猜测帧头、不补零。
  function parseFrames(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const frames = [];
    for (let offset = 0; offset < bytes.length;) {
      if (frames.length >= 64) throw new Error('一次最多读取 64 帧，请拆分记录文件。');
      const remaining = bytes.length - offset;
      if (remaining < 16) throw new Error(`偏移 ${offset} 处仅剩 ${remaining} 字节，帧头不完整。`);
      if (view.getUint16(offset, true) !== 0x394d || view.getUint16(offset + 2, true) !== 1) {
        throw new Error(`偏移 ${offset} 处没有 V1 帧头，可能缺少开头数据、混入其他内容或帧序错位。`);
      }
      const ping = view.getUint32(offset + 4, true);
      const config = view.getUint16(offset + 8, true);
      const groups = view.getUint32(offset + 10, true);
      if (!groups || groups > MAX_GROUPS || (config & 15) !== 15 || view.getUint16(offset + 14, true) !== 0) {
        throw new Error(`PING ${ping} 的组数或配置不符合当前四通道 V1 格式。`);
      }
      const length = 24 + groups * 20;
      if (remaining < length) {
        throw new Error(`PING ${ping} 应有 ${length} 字节，实际剩余 ${remaining} 字节，缺 ${length - remaining} 字节。`);
      }
      const footer = offset + length - 8;
      const quality = view.getUint16(footer + 6, true);
      if (view.getUint16(footer, true) !== 0x454e || view.getUint32(footer + 2, true) !== groups || (quality & ~4)) {
        throw new Error(`PING ${ping} 的帧尾、实际组数或异常标志错误，可能缺包、重复或错位。`);
      }
      const iq = new Int16Array(groups * 8);
      const blank = new Uint8Array(groups);
      const stats = emptyStats();
      let valid = 0, firstValid = -1;
      for (let g = 0; g < groups; g++) {
        const base = offset + 16 + g * 20;
        const status = view.getUint32(base, true);
        if (status & ~1) throw new Error(`PING ${ping} 第 ${g} 组存在非法状态字段。`);
        blank[g] = status & 1;
        for (let c = 0; c < 8; c++) iq[g * 8 + c] = view.getInt16(base + 4 + c * 2, true);
        if (blank[g]) continue;
        valid++;
        if (firstValid < 0) firstValid = g;
        for (let c = 0; c < 4; c++) {
          const s = stats[c], i = iq[g * 8 + c * 2], q = iq[g * 8 + c * 2 + 1];
          s.iMin = Math.min(s.iMin, i); s.iMax = Math.max(s.iMax, i);
          s.qMin = Math.min(s.qMin, q); s.qMax = Math.max(s.qMax, q);
          s.iSum += i; s.qSum += q; s.iSquares += i * i; s.qSquares += q * q;
        }
      }
      if (valid) stats.forEach(s => {
        s.iMean = s.iSum / valid; s.qMean = s.qSum / valid;
        s.iRms = Math.sqrt(s.iSquares / valid); s.qRms = Math.sqrt(s.qSquares / valid);
      });
      frames.push({ ping, config, groups, bytes: length, quality, iq, blank, stats, valid,
        blankCount: groups - valid, firstValid, raw: bytes.slice(offset, offset + length) });
      offset += length;
    }
    if (!frames.length) throw new Error('文件为空，没有完整采集帧。');
    return frames;
  }

  function parse(input, filename) {
    const decoded = /\.bin$/i.test(filename)
      ? { bytes: input instanceof Uint8Array ? input : new Uint8Array(input), peer: '' }
      : readText(String(input));
    return { frames: parseFrames(decoded.bytes), peer: decoded.peer, sourceBytes: decoded.bytes.length };
  }

  // 明确标为模拟数据；不把示例当作设备实测。用于离线查看界面和缩放操作。
  function demo() {
    const groups = 4000, bytes = new Uint8Array(24 + groups * 20), view = new DataView(bytes.buffer);
    view.setUint16(0, 0x394d, true); view.setUint16(2, 1, true);
    view.setUint32(4, 1, true); view.setUint16(8, 0x1f, true); view.setUint32(10, groups, true);
    let seed = 20261125;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const normal = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, random()))) * Math.cos(2 * Math.PI * random());
    for (let g = 0; g < groups; g++) {
      view.setUint32(16 + g * 20, g < 17 ? 1 : 0, true);
      for (let c = 0; c < 8; c++) view.setInt16(20 + g * 20 + c * 2, Math.round(normal() * (c >= 6 ? 3 : 2.4)), true);
    }
    view.setUint16(bytes.length - 8, 0x454e, true); view.setUint32(bytes.length - 6, groups, true);
    return parseFrames(bytes);
  }

  function csv(frame) {
    const lines = ['group,blank,I0,Q0,I1,Q1,I2,Q2,I3,Q3'];
    for (let g = 0; g < frame.groups; g++) {
      lines.push(`${g},${frame.blank[g]},${Array.from(frame.iq.subarray(g * 8, g * 8 + 8)).join(',')}`);
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  const api = { parse, parseFrames, readText, hexBytes, demo, csv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.N6IQ = api;
})(globalThis);
