# 项目约定

- 使用中文沟通，Git 提交遵循 Conventional Commits：`<英文小写类型>: <简体中文具体摘要>`。
- 根目录为可维护源码，`dist/` 为生成产物；修改源码后运行 `powershell -File build.ps1` 并同步产物。
- 保留离线、双击打开、无 CDN 和无数据上传的行为。
- 不提交真实记录、个人凭据、其他工程或 `build/qa/` 中的临时内容。
- 对应改动运行 `node tests/parser.test.cjs`、`node tests/raw-parser.test.cjs`、`node tests/fft.test.cjs`；浏览器检查先运行 RAW 测试和构建，再执行 `node tests/browser.test.cjs`。
- 数据格式与 DSP 改动需要数值测试，界面改动需要检查实际 Canvas 渲染和窄屏布局。
- 时域与 FFT 的 Y 轴控制保持独立，电压只表示 ADC 端等效值，参考频率不代表实测主频。
- 时域峰峰值为有效样本 max-min，测量模块改动运行 `node tests/measure.test.cjs`；测量不受 Y 轴裁剪影响。
- 相关改动完成并验证后，只提交任务相关文件，再推送到仓库远程；不要改写其他人的历史。
