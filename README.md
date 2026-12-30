# Second Brain

Second Brain 是一款本地优先的 Windows 和 macOS 桌面应用。把网页、手机分享链接和论文收进待学习列表，阅读时找回相关旧知，把想留下的内容整理成可追溯的知识卡，再通过知识网络和每日复习持续使用。

**想先动手试试？** 从下面的「本地运行」启动应用，或打开「课程版」体验自带的示例知识库。课程示例不需要模型密钥或微信绑定。此仓库提供源码；可直接下载的桌面包与演示视频以 [Releases](https://github.com/Iloverice-wang/Second-Brain/releases) 实际发布的资产为准。

## 课程版

详见 [课程验收与答辩演示](docs/course-acceptance.md)。课程版使用独立资料库，新库内置两份教学资料、11 张知识卡、10 条关联和 1 个到期复习任务。先完成下方依赖及原生工具安装，再运行 `pnpm build`、`pnpm course`；打包用 `pnpm pack:course`。

## 主要功能

- 微信公众号与普通网页链接导入，保留原链接、离线正文、页面资源与全页截图。
- 小红书图文笔记专用归档：提取标题、作者、正文与多张图片并保存到本地。
- 抖音视频专用归档：提取作者、文案、话题、发布时间、封面、原视频及页面提供的字幕；受限内容仍保留原链接和页面快照。
- WeiXinClawbot 手机投递箱：扫码绑定后，把手机微信收到的分享链接直接排入“待学习”；不经过 Hermes、不调用模型，Mac 重启后按持久化游标续取并去重。
- 图片本地 OCR（macOS Vision / Windows 系统文字识别，不上传图片）、PDF 文本提取、TXT/Markdown 导入。
- 学术论文搜索与精读：支持 OpenAlex、arXiv、精确编号/链接及本地 PDF。英文阅读保留原页，中文按阅读顺序重排，逐段保存译文；未译段落保留英文，可核对图表原页。
- 原网页和阅读模式切换，正文中自动标记已经学过的概念。
- 可用本机 Codex 登录（需联网）、本机兼容推理服务或云端兼容 API；对话与确认入库分开。
- 从 AI 回答中选取内容，确认新建或补充一张知识卡；每个概念只保留一个持续更新的家。
- 在「来源对照」按资料查看已确认的笔记与原文摘录，回到来源核对；「修订」保留每次保存时的正文。AI 深化草稿区分各篇笔记和原文。
- 知识图谱可按关系筛选、在两张卡间查找最短路径。明确的前置、演进、使用和对照表述生成待确认线索，能看到方向和依据。
- 首页「接下来学什么」根据近期阅读、研究方向和复习自评给出最多三条建议；建议不修改复习计划。
- 用户手动完成学习并选择本次真正学到的知识点。
- 全局全文搜索、中英文别名、译文检索、可编辑的知识关系图、专注读卡与按日主动回忆。
- 在「专注阅读」里用 A− / A+ 调节正文（16–24 px），点字号恢复默认，Esc 返回图谱。AI 深化草稿按卡片和版本隔离，可移除建议关联再采用。
- 复习时先独立回忆，按 ⌘ Enter 对照卡片和上次回答。自评前可看到实际间隔，结束后可查看每张卡的下次复习日期。
- SQLite 本地存储、系统加密 API Key（macOS 钥匙串 / Windows DPAPI）、完整备份导出与恢复。

## 本地运行

### Windows

使用 Node.js 24 和 pnpm 11.25，在项目目录运行：

```powershell
pnpm install --frozen-lockfile
node node_modules/electron/install.js
pnpm dev
```

Windows 使用系统 OCR 和简体中文语音识别组件，可在 Windows 设置的语言选项中安装对应语言包。
构建后可运行 `pnpm start`。使用 `pnpm dist:win` 生成安装程序和便携版，或使用 `pnpm pack:win` 生成可直接启动的 Windows 应用目录。

如果使用本机 Codex，设置页可以同步实际可用的模型。运行真实连接测试需要单独登录、联网，并可能消耗账号额度；普通本地体验无需运行这项测试。

```powershell
pnpm typecheck
pnpm test
pnpm test:e2e
$env:ZHIJI_TEST_REAL_CODEX_CHAT = '1'
pnpm exec playwright test tests/e2e/codex-live.spec.ts
```

### macOS

环境：Apple Silicon Mac、Node.js 24（含 node:sqlite）、pnpm 11.25、Xcode Command Line Tools。

```bash
pnpm install --frozen-lockfile
node node_modules/electron/install.js
pnpm native:icon
pnpm native:ocr
pnpm native:speech
pnpm dev
```

第一次使用时进入“设置”，选本机已登录的 Codex，或在 API 页填写兼容服务的地址和模型名。本机服务可填写如 `http://127.0.0.1:1234/v1`（使用你自己的实际端口、路径和模型名），无需云端密钥。云端兼容服务要求 HTTPS 和 API Key。

若要从手机投递链接，进入“设置 → 微信投递箱”，点击“获取绑定二维码”，用手机微信扫码并确认。绑定后应用会注册为 macOS 登录项；关闭窗口不会停止收件，点击 Dock 图标可重新打开界面。

## 验证与打包

```bash
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm dist
```

构建产物位于 `dist/`。当前本地构建会使用机器上可用的签名身份，但未进行 Apple notarization；若对外分发，需要配置正式 Developer ID 与公证凭据。

日常开发使用隔离的开发版，避免覆盖正在阅读的稳定版：

```bash
pnpm build
pnpm pack:development
```

开发版产物位于 `dist-development/`。它使用独立的 Bundle ID 和 `zhiji-development` 用户数据目录。正式版保留原有数据目录；测试新构建时请使用开发版，避免影响日常知识库。

## 数据与隐私

- 数据库、归档正文和图片默认保存在 Electron 的 macOS 用户数据目录；可在“设置 → 在 Finder 中查看数据”打开。
- 图片 OCR 完全在本机运行。
- 启用 AI 后，归档可能自动触发知识候选和论文翻译。对话可能携带文章、知识库索引、相关卡片与历史消息。Codex 和云端 API 需要联网；敏感材料请先配置可信的本地推理服务。课程版不内置推理模型。
- API Key 使用 Electron `safeStorage`，在 macOS 上由钥匙串能力加密。
- WeiXinClawbot 的 iLink 凭据同样通过 `safeStorage` 加密，独立保存在本机，不进入知迹备份和 Git 仓库。
- 建议定期从设置页导出 `.zhiji-backup`。恢复前应用会自动生成一份恢复点。

## 当前边界

- 小红书和抖音会受登录、反爬和动态渲染限制；遇到登录或验证页时，需要先在知迹的原网页区域完成登录再归档。
- 抖音只在页面实际提供字幕时保存字幕；目前不会通过 AI 猜测视频语音，也尚未内置离线语音转写模型。
- 微信公众号页面结构变化时，阅读模式可能需要重新归档或使用截图。
- WeiXinClawbot 使用微信 iLink 的持久化同步游标恢复正常睡眠和关机期间的消息；服务端没有公开承诺无限期留存，因此不保证数月离线后的全部历史仍可续取。
- 搜索是本地 SQLite FTS5 全文检索，会同时覆盖标题、别名、知识正文与来源正文；暂未下载大型本地向量模型。
- 论文搜索只下载公开可访问的 PDF，不绕过登录、订阅或付费墙；暂不支持为纯扫描 PDF 自动生成全文 OCR。中文 PDF 会完整保留原页并覆盖识别出的正文区域，因此复杂装饰、非标准文字层或正文与图表严重重叠的论文仍可能需要人工核对。
- 当前 macOS 打包目标为 Apple Silicon，未做 Apple 公证；Windows 构建和测试需分别验证，不以 macOS 结果代替。

## 技术结构

- Electron + React + TypeScript
- SQLite / FTS5（`node:sqlite`）
- macOS Vision OCR（Swift 小型本地进程）
- Mozilla Readability + sanitize-html 离线正文
- OpenAI-compatible API SDK
- Vitest + Playwright Electron E2E

产品边界见 [PRODUCT.md](./PRODUCT.md)，视觉基线见 [DESIGN.md](./DESIGN.md)。

## 状态

当前版本为 `0.1.0`。站点导入受各平台页面结构及访问限制影响；未连接 AI 时仍可使用本地资料、示例知识卡、知识网络与复习。公开分发与授权以正式发布说明和仓库许可证为准。
