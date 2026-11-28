// 使用 Node 内置 WebSocket 和本机 Edge/Chrome 检查真正的离线页面，无额外依赖。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const parser = require('../parser.js');
const output = path.resolve(__dirname, '../build/qa');
fs.mkdirSync(output, { recursive: true });
const browserPath = process.env.IQ_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(output, 'profile-' + Date.now());
const downloads = path.join(output, 'downloads-' + Date.now());
fs.mkdirSync(downloads, { recursive: true });
const child = spawn(browserPath, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
let socket, sequence = 0; const pending = new Map(), errors = [], external = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const result = await check(); if (result) return result; await sleep(80); }
  throw new Error('Timeout: ' + label);
}
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text + ': ' + response.exceptionDetails.exception?.description);
  return response.result.value;
}
async function upload(filename) {
  if (!fs.existsSync(filename)) throw new Error('Browser test input does not exist: ' + filename);
  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-input' });
  await call('DOM.setFileInputFiles', { nodeId, files: [path.resolve(filename)] });
}
async function screenshot(name, full = false) {
  const params = { format: 'png', captureBeyondViewport: full };
  if (full) {
    const layout = await call('Page.getLayoutMetrics');
    params.clip = { x: 0, y: 0, width: layout.cssContentSize.width, height: layout.cssContentSize.height, scale: 1 };
  }
  const shot = await call('Page.captureScreenshot', params);
  fs.writeFileSync(path.join(output, name), Buffer.from(shot.data, 'base64'));
}
async function main() {
  const active = await waitFor(() => {
    const name = path.join(profile, 'DevToolsActivePort');
    return fs.existsSync(name) && fs.readFileSync(name, 'utf8').split('\n')[0];
  }, 'browser startup');
  const pages = await (await fetch(`http://127.0.0.1:${active}/json/list`)).json();
  const page = pages.find(item => item.type === 'page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  socket.addEventListener('message', event => {
    const response = JSON.parse(event.data);
    if (response.id) {
      const item = pending.get(response.id); if (!item) return;
      clearTimeout(item.timer); pending.delete(response.id);
      if (response.error) item.reject(new Error(response.error.message)); else item.resolve(response.result);
    } else if (response.method === 'Runtime.exceptionThrown') errors.push(response.params.exceptionDetails);
    else if (response.method === 'Network.requestWillBeSent' && /^https?:/.test(response.params.request.url)) external.push(response.params.request.url);
  });
  await call('Page.enable'); await call('Runtime.enable'); await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1120, deviceScaleFactor: 1, mobile: false });
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await call('Page.navigate', { url: pathToFileURL(path.resolve(__dirname, '../dist/N6-IQ-Analyzer.html')).href });
  await waitFor(() => evaluate('document.readyState === "complete" && typeof N6IQ === "object"'), 'offline page');
  assert(await evaluate('document.getElementById("frame-state").textContent === "等待文件"'));
  assert(await evaluate('document.getElementById("full-scale").value === "2.4"'));
  await evaluate('document.getElementById("demo-button").click()');
  await waitFor(() => evaluate('document.getElementById("metric-bytes").textContent === "80,024 B"'), 'demo load');
  assert(await evaluate('document.getElementById("page-subtitle").textContent.includes("模拟")'));
  const adc = process.argv[2], large = process.argv[3], incomplete = process.argv[4];
  if (adc) {
    await upload(adc);
    await waitFor(() => evaluate('!document.getElementById("page-subtitle").textContent.includes("模拟") && document.getElementById("metric-groups").textContent === "3,983 / 4,000"'), 'real ADC import');
    assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(6)").textContent === "2.365"'));
  }
  await evaluate(`window.testLabels=[];window.originalFill=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,...args){window.testLabels.push(String(text));return window.originalFill.call(this,text,...args)};document.getElementById('y-mode').value='manual';document.getElementById('y-mode').dispatchEvent(new Event('change'));document.getElementById('y-min').value='-100';document.getElementById('y-max').value='100';document.getElementById('y-max').dispatchEvent(new Event('change'))`);
  await waitFor(() => evaluate('testLabels.includes("100") && testLabels.includes("-100")'), 'manual Y scale');
  await evaluate(`document.getElementById('y-min').value='200';document.getElementById('y-min').dispatchEvent(new Event('change'))`);
  assert(await evaluate('document.getElementById("message").classList.contains("error")'));
  await evaluate(`document.getElementById('y-mode').value='auto';document.getElementById('y-mode').dispatchEvent(new Event('change'));document.getElementById('range-count').value='512';document.getElementById('range-count').dispatchEvent(new Event('change'))`);
  await waitFor(() => evaluate('document.getElementById("range-count").value === "512"'), 'window range');
  const bounds = await evaluate('JSON.stringify(document.querySelector("canvas").getBoundingClientRect().toJSON())');
  const r = JSON.parse(bounds), x = r.x + r.width / 2, y = r.y + r.height / 2;
  await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaY: -300, deltaX: 0 });
  await waitFor(() => evaluate('Number(document.getElementById("range-count").value) < 512'), 'wheel zoom');
  const oldStart = await evaluate('Number(document.getElementById("range-start").value)');
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 60, y, button: 'left', buttons: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - 60, y, button: 'left', clickCount: 1 });
  await waitFor(() => evaluate(`Number(document.getElementById("range-start").value) > ${oldStart}`), 'drag pan');
  await evaluate('document.getElementById("compare-view").click()');
  await waitFor(() => evaluate('document.querySelectorAll("#plots canvas").length === 4'), 'four channels');
  await evaluate('document.getElementById("measure").value="amplitude";document.getElementById("measure").dispatchEvent(new Event("change"))');
  await waitFor(() => evaluate('document.getElementById("legend-q-label").hidden'), 'amplitude');
  await evaluate('document.getElementById("measure").value="iq";document.getElementById("measure").dispatchEvent(new Event("change"));document.getElementById("fit-button").click()');
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 50 });
  await sleep(120);
  await screenshot('desktop.png', true);
  if (adc) {
    await evaluate('document.getElementById("export-bin").click()');
    const bin = await waitFor(() => fs.readdirSync(downloads).find(name => name.endsWith('.bin')), 'BIN download');
    const expected = parser.parse(fs.readFileSync(adc, 'utf8'), adc).frames[0].raw;
    assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(downloads, bin))), expected);
    await evaluate('document.getElementById("export-csv").click()');
    const csv = await waitFor(() => fs.readdirSync(downloads).find(name => name.endsWith('.csv')), 'CSV download');
    assert.equal(fs.readFileSync(path.join(downloads, csv), 'utf8').split('\r\n').length, 4001);
  }
  if (incomplete) {
    await upload(incomplete);
    await waitFor(() => evaluate('document.getElementById("message").classList.contains("error")'), 'incomplete error');
    assert(await evaluate('document.getElementById("metric-bytes").textContent === "80,024 B"'));
  }
  if (large) {
    await upload(large);
    await waitFor(() => evaluate('document.getElementById("metric-bytes").textContent === "2,000,024 B"'), '100k frame');
    assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(2)").textContent.includes("-32768")'));
    await evaluate('document.getElementById("range-count").value="1";document.getElementById("range-count").dispatchEvent(new Event("change"))');
    await waitFor(() => evaluate('document.getElementById("range-count").value === "1"'), 'single group zoom');
  }
  // RAW 沿用 UDP 日志入口，检查用户可操作的格式切换、码值/电压、八通道及原始导出。
  const select = async (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(value)};document.getElementById(${JSON.stringify(id)}).dispatchEvent(new Event('change'))`);
  await select('data-mode', 'raw');
  assert(await evaluate('!document.getElementById("raw-settings").hidden'));
  await upload(path.join(output, 'raw-test.txt'));
  await waitFor(() => evaluate('document.getElementById("metric-groups").textContent === "2 / 2"'), 'RAW UDP log');
  assert(await evaluate('document.getElementById("frame-state").textContent.includes("完整性未知")'));
  assert(await evaluate('document.getElementById("sample-rate").value === "24000000"'));
  assert(await evaluate('document.getElementById("legend-q-label").hidden'));
  assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(2)").textContent === "-8192 ～ 0"'));
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "8,192 码"'), 'RAW code peak-to-peak');
  await select('raw-unit', 'mv');
  await waitFor(() => evaluate('document.querySelector("#stats-body tr td:nth-child(2)").textContent === "-1200.000 ～ 0.000"'), 'ADC voltage scale');
  assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(4)").textContent === "848.528"'));
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "1200.000 mVpp"'), 'mVpp');
  await select('raw-unit', 'v');
  assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(2)").textContent === "-1.200000 ～ 0.000000"'));
  assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(4)").textContent === "0.848528" && document.querySelector("#stats-body tr td:nth-child(5)").textContent === "0.600000"'));
  assert(await evaluate('document.querySelector("#stats-head th:nth-child(4)").textContent === "RMS / V" && document.querySelector("#stats-head th:nth-child(6)").textContent === "峰峰值 / Vpp"'));
  await select('full-scale', '0.0024');
  assert(await evaluate('document.querySelector("#stats-body tr td:nth-child(4)").textContent === "0.000849"'));
  await select('full-scale', '2.4');
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "1.200000 Vpp"'), 'Vpp');
  await select('range-count', '1');
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "0.000000 Vpp"'), 'visible Vpp');
  await select('pp-scope', 'full');
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "1.200000 Vpp"'), 'full-frame Vpp independent of zoom');
  await select('y-mode', 'manual'); await select('y-min', '-0.1'); await select('y-max', '0.1');
  await waitFor(() => evaluate('document.querySelector("#pp-readouts .pp-value").textContent === "1.200000 Vpp"'), 'Vpp independent of Y clipping');
  await select('range-count', '2'); await select('pp-scope', 'visible');
  await select('y-mode', 'full');
  await waitFor(() => evaluate('document.getElementById("y-min").value === "-1.2" && Math.abs(Number(document.getElementById("y-max").value) - 8191*2.4/16384) < 1e-12'), 'time full-scale voltage axis');
  await select('y-mode', 'auto');
  await select('full-scale', '0');
  assert(await evaluate('document.getElementById("message").classList.contains("error")'));
  await select('full-scale', '2.4'); await select('raw-unit', 'code');
  await evaluate('document.getElementById("export-csv").click()');
  const rawCsv = await waitFor(() => fs.readdirSync(downloads).find(name => /^RAW.*\.csv$/.test(name)), 'RAW CSV');
  const rawText = fs.readFileSync(path.join(downloads, rawCsv), 'utf8');
  assert(rawText.includes('ADC1,ADC2,ADC3,ADC4')); assert(rawText.includes('0,0,-8192,-1,0,8191'));
  await evaluate('document.getElementById("export-bin").click()');
  const rawBin = await waitFor(() => fs.readdirSync(downloads).find(name => /^RAW.*\.bin$/.test(name)), 'RAW BIN');
  assert.equal(fs.readFileSync(path.join(downloads, rawBin)).length, 16);
  await select('raw-container', 'v1');
  await upload(path.join(output, 'raw-shell.bin'));
  await waitFor(() => evaluate('document.getElementById("metric-groups").textContent === "1 / 2"'), 'RAW shell BLANK');
  assert(await evaluate('document.getElementById("metric-ping").textContent === "077"'));
  await select('raw-container', 'bare'); await select('raw-channels', '8');
  await upload(path.join(output, 'raw-eight.bin'));
  await waitFor(() => evaluate('document.querySelectorAll("#stats-body tr").length === 8'), 'eight RAW channels');
  await evaluate('document.getElementById("compare-view").click()');
  assert(await evaluate('document.querySelectorAll("#plots canvas").length === 8'));
  await waitFor(() => evaluate('!document.getElementById("fft-results").hidden && document.getElementById("fft-peak").textContent.includes("500.")'), 'RAW sine FFT');
  await select('fft-unit', 'mv');
  assert(await evaluate('!document.getElementById("fft-results").hidden'));
  await select('fft-unit', 'v');
  assert(await evaluate('!document.getElementById("fft-results").hidden'));
  await select('fft-y-mode', 'full');
  assert(await evaluate('document.getElementById("fft-y-min").value === "0" && document.getElementById("fft-y-max").value === "1.2"'));
  await select('fft-y-mode', 'manual');
  await evaluate('window.testLabels=[]');
  await select('fft-y-max', '0.1');
  assert(await evaluate('testLabels.includes("0.1") && !document.getElementById("fft-results").hidden'));
  await select('fft-y-min', '0.2');
  assert(await evaluate('!document.getElementById("fft-error").hidden && !document.querySelector(".fft-y-controls").hidden'));
  await select('fft-y-min', '0');
  assert(await evaluate('!document.getElementById("fft-results").hidden'));
  await select('fft-y-mode', 'auto');
  assert(await evaluate('Number(document.getElementById("fft-y-max").value) > 0 && document.getElementById("fft-y-max").disabled'));
  await select('fft-window', 'rectangular'); await select('fft-window', 'hann');
  await select('fft-reference', '20000');
  assert(await evaluate('document.getElementById("fft-target").textContent.includes("Nyquist")'));
  await select('fft-reference', '501');
  await evaluate('document.getElementById("fft-export").click()');
  const fftCsv = await waitFor(() => fs.readdirSync(downloads).find(name => /^FFT.*\.csv$/.test(name)), 'FFT CSV download');
  assert(fs.readFileSync(path.join(downloads, fftCsv), 'utf8').includes('frequency_Hz,peak_amplitude_codes,amplitude_dBFS'));
  await screenshot('raw-desktop.png', true);
  await select('raw-endian', 'big');
  await evaluate('document.getElementById("reparse-button").click()');
  assert(await evaluate('document.getElementById("message").classList.contains("error")'));
  assert(await evaluate('document.querySelectorAll("#stats-body tr").length === 8'));
  await select('raw-endian', 'little');
  await evaluate('document.getElementById("reparse-button").click()');
  assert(await evaluate('!document.getElementById("message").classList.contains("error")'));
  const realRaw = process.argv[5];
  if (realRaw) {
    await select('raw-channels', '1'); await select('raw-head', '64'); await select('raw-tail', '16');
    await select('raw-expected', '4096'); await upload(realRaw);
    await waitFor(() => evaluate('document.getElementById("fft-peak").textContent === "164.130 kHz" && document.getElementById("metric-bytes").textContent === "8,272 B"'), 'actual ADC FFT');
    assert(await evaluate('document.getElementById("fft-target").textContent === "-28.13 dBFS"'));
    await select('fft-unit', 'dbfs');
    await select('fft-y-mode', 'full');
    assert(await evaluate('document.getElementById("fft-y-min").value === "-120" && document.getElementById("fft-y-max").value === "0"'));
    await evaluate('document.getElementById("fft-reference-range").click()');
    assert(await evaluate('Number(document.getElementById("fft-x-min").value) > 300'));
    await screenshot('fft-real-desktop.png', true);
    await evaluate('document.getElementById("fft-full-range").click()');
    await select('range-count', '128');
    await waitFor(() => evaluate('document.getElementById("range-count").value === "128"'), 'FFT visible selection');
    assert(await evaluate('document.getElementById("fft-points").textContent.startsWith("4,096")'));
    await select('fft-scope', 'visible');
    assert(await evaluate('document.getElementById("fft-points").textContent === "128 / 128"'));
    await select('range-count', '1');
    await waitFor(() => evaluate('!document.getElementById("fft-error").hidden && document.getElementById("fft-results").hidden'), 'FFT too short');
    await select('fft-scope', 'full');
    assert(await evaluate('!document.getElementById("fft-results").hidden'));
    await select('fft-x-min', '13000');
    assert(await evaluate('!document.getElementById("fft-error").hidden'));
    await evaluate('document.getElementById("fft-full-range").click()');
    assert(await evaluate('document.getElementById("fft-error").hidden'));
    await evaluate('document.getElementById("fit-button").click()');
  }
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 1000, deviceScaleFactor: 1, mobile: true });
  await sleep(150);
  assert(await evaluate('document.documentElement.scrollWidth <= 390'), 'Mobile horizontal overflow');
  await screenshot('mobile.png', true);
  assert.equal(errors.length, 0, JSON.stringify(errors)); assert.equal(external.length, 0, 'Unexpected network access');
  console.log('PASS browser: offline IQ/RAW, time Vpp/code/mV, visible/full scope and Y clipping, FFT and axis controls, exports, narrow layout, no external requests');
  console.log('Screenshots: ' + output);
}
main().catch(async error => {
  console.error(error); process.exitCode = 1;
  if (socket?.readyState === WebSocket.OPEN) {
    try { console.error('Page state:', await evaluate('JSON.stringify({message:document.getElementById("message")?.textContent,fft:document.getElementById("fft-error")?.textContent,errors:window.testErrors})')); } catch {}
  }
}).finally(async () => {
  if (socket && socket.readyState === WebSocket.OPEN) { try { await call('Browser.close'); } catch {} socket.close(); }
  child.kill();
});
