<p align="center">
  <img src="assets/app-icon.png" width="88" height="88" alt="Second Brain 图标">
</p>

<h1 align="center">Second Brain</h1>

<p align="center"><strong>读过的内容，能找回出处，也能在下一次阅读时用上。</strong></p>
<p align="center">本地优先的桌面学习工作台 · Windows / macOS</p>
<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#数据与隐私">数据与隐私</a>
</p>

![Second Brain 知识库：当前知识卡、概念关系图和可追溯的正文](docs/evidence/course-map.png)

## 它能帮你做什么

论文、公众号和网页里的知识，常常在不同时间、用不同说法出现。Second Brain 把资料留在原处、把理解写进知识卡，让你以后既能回到证据，也能看见自己的理解是怎么变的。

| 从这里开始 | 在 Second Brain 里做什么 |
| --- | --- |
| **收集** | 粘贴分享链接，或导入本地 PDF、图片、TXT 和 Markdown。配置微信投递箱后，可以从手机发链接到桌面端的「待学习」。 |
| **阅读** | 在阅读界面看原文和相关旧知识。论文可按标题或 arXiv 编号检索，也可直接导入 PDF；连接 AI 后可逐段翻译，并回看原页核对图表。 |
| **整理** | 从 AI 解释里选取值得保留的内容，确认新建知识卡，或补充到已有卡片。卡片保留来源与修订记录，不把整段对话自动写入知识库。 |
| **串联** | 查看概念之间的依赖、对照和应用关系，筛选关系类型，或查找两张卡之间的路径。关系建议可核对依据后再确认。 |
| **回忆** | 先写下自己记得的内容，再揭晓知识卡。按记忆程度自评，安排下一次复习。 |

例如，第一次读论文时可以记录「投机解码的验证步骤」。下一篇资料解释了为什么验证依赖因果注意力，就补到原卡并保留新出处。过几天复习时，不只是重读定义，而是回答「如果去掉这个条件，哪一步会失效？」。

## 界面预览

| 专注读卡 | 每日复习 |
| --- | --- |
| ![专注读卡界面：正文、来源对照与修订入口](docs/evidence/course-reading.png) | ![每日复习界面：回忆题、对照原卡与三档自评](docs/evidence/course-review.png) |
| 放大正文，按需切到「来源对照」或「修订」。 | 先独立回答，再核对，并按掌握程度安排下次复习。 |

截图使用示例数据。

## 快速开始

当前可从源码运行。预编译安装包以 [GitHub Releases](https://github.com/Iloverice-wang/Second-Brain/releases) 实际发布的文件为准。

需要 **Node.js 24**、**pnpm 11.25** 和 Git。macOS 上如果要编译本地 OCR 和语音组件，还需要 Xcode Command Line Tools。

```sh
git clone https://github.com/Iloverice-wang/Second-Brain.git
cd Second-Brain
pnpm install --frozen-lockfile
node node_modules/electron/install.js
pnpm dev
```

启动后，先在首页导入一份 PDF 或粘贴一条公开网页链接。打开资料后即可尝试阅读、搜索和管理本地资料。要使用 AI 问答、翻译或知识卡草稿，再到「设置」连接已登录的本机 Codex，或配置兼容 API；微信投递需要另行绑定。

<details>
<summary>平台说明、测试和打包</summary>

**Windows：** 使用系统 OCR 和语音识别，可在 Windows 语言设置中安装所需语言包。用 `pnpm dist:win` 生成安装程序与便携版；用 `pnpm pack:win` 生成可直接启动的目录。

**macOS（Apple Silicon）：** 用 `pnpm native:ocr` 和 `pnpm native:speech` 构建本地辅助程序，之后可再次运行 `pnpm dev`。用 `pnpm dist` 打包。普通本地构建不包含 Apple 公证。

```sh
pnpm typecheck
pnpm test
pnpm test:e2e
```

打包产物位于 `dist/`。开发运行使用独立数据目录，不会把正式知识库当测试库。

</details>

## 数据与隐私

- **本地保存。** 资料归档、知识卡、来源关系和复习进度保存在本机；可在设置中导出备份。搜索使用 SQLite FTS5，不要求云端向量服务。
- **AI 连接由你选择。** 本地 OCR 不上传图片。连接云端模型或使用需联网的 Codex 时，提问、引用的原文片段和相关上下文可能发送到所选服务。处理敏感资料时，请谨慎选择服务。
- **外部来源有访问限制。** 小红书、抖音和公众号能否提取正文或媒体，取决于页面可访问性和实际提供的内容。视频字幕只在页面提供时提取；扫描件或复杂论文版式也可能需要回到原页核对。

应用使用 Electron、React 和 TypeScript。架构与产品边界见 [PRODUCT.md](PRODUCT.md)，界面设计见 [DESIGN.md](DESIGN.md)。
