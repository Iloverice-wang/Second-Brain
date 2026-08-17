# 知迹

知迹是一款面向 macOS 的本地第二大脑：把微信公众号、网页、图片、PDF 等临时接触到的知识放进一个稳定的学习现场，原文居中、旧知识在左、陪读 AI 在右。AI 只提出解释和知识卡草稿，用户确认后才会写入长期记忆。

## 第一版已经包含

- 微信公众号与普通网页链接导入，保留原链接、离线正文、页面资源与全页截图。
- 小红书图文笔记专用归档：提取标题、作者、正文与多张图片并保存到本地。
- 抖音视频专用归档：提取作者、文案、话题、发布时间、封面、原视频及页面提供的字幕；受限内容仍保留原链接和页面快照。
- WeiXinClawbot 手机投递箱：扫码绑定后，把手机微信收到的分享链接直接排入“待学习”；不经过 Hermes、不调用模型，Mac 重启后按持久化游标续取并去重。
- 图片本地 OCR（macOS Vision，不上传图片）、PDF 文本提取、TXT/Markdown 导入。
- 学术论文搜索与精读：通过 OpenAlex 和 arXiv 检索开放论文，确认后下载 PDF 到本地；仅保留“英文 / 中文”两种 PDF 视图。英文直接显示原 PDF，中文在同一页版式上只替换正文段落，标题、作者、章节名、图表、公式、引用、脚注与参考文献保持原文；专业译文后台生成且可断点续传。
- 原网页和阅读模式切换，正文中自动标记已经学过的概念。
- OpenAI-compatible 陪读 API，可配置 DeepSeek 等服务；当前文章与相关旧知识会一起进入提问上下文。
- 从 AI 回答中选取内容，确认新建或补充一张知识卡；每个概念只保留一个持续更新的家。
- 知识卡版本、来源摘录、来源次数、学习次数和关系；来源轨迹可回跳到离线原文位置。
- 用户手动完成学习并选择本次真正学到的知识点。
- 全局全文搜索、最近学习记录、默认 3 条且可配置的关联知识与主动回忆复习。
- SQLite 本地存储、macOS 钥匙串加密 API Key、完整备份导出与恢复。

## 本地运行

环境：Apple Silicon Mac、Node.js 22+、pnpm、Xcode Command Line Tools。

```bash
pnpm install
pnpm native:icon
pnpm native:ocr
pnpm dev
```

第一次使用时进入“设置”，填写兼容 OpenAI API 的地址、模型名和 API Key。DeepSeek 的 API 地址通常填写 `https://api.deepseek.com`；具体可用模型名以你的服务商账号为准。

若要从手机投递链接，进入“设置 → 微信投递箱”，点击“获取绑定二维码”，用手机微信扫码并确认。绑定后知迹会注册为 macOS 登录项；关闭窗口不会停止收件，点击 Dock 中的知迹可重新打开界面。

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

开发版产物位于 `dist-development/`，应安装为「知迹开发版.app」。它使用独立的 Bundle ID 和 `zhiji-development` 用户数据目录，可与「知迹.app」同时运行。后续验证新功能时只替换开发版。

## 数据与隐私

- 数据库、归档正文和图片默认保存在 Electron 的 macOS 用户数据目录；可在“设置 → 在 Finder 中查看数据”打开。
- 图片 OCR 完全在本机运行。
- 信息源完成归档后，正文会发送到所配置的 AI API 以生成知识候选；向陪读 AI 提问时会发送相关正文片段和少量相关知识卡。导入论文后，程序只会把版面识别出的正文段落分批发送到该 API 生成中文译文；原始 PDF、逐页底图和最终中文 PDF 都只保存在本地。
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
- 当前安装包仅生成 Apple Silicon 版本，未做 App Store 沙盒和 Apple 公证。

## 技术结构

- Electron + React + TypeScript
- SQLite / FTS5（`node:sqlite`）
- macOS Vision OCR（Swift 小型本地进程）
- Mozilla Readability + sanitize-html 离线正文
- OpenAI-compatible API SDK
- Vitest + Playwright Electron E2E

产品边界见 [PRODUCT.md](./PRODUCT.md)，视觉基线见 [DESIGN.md](./DESIGN.md)。

## 状态

这是个人优先、私有开发的 `0.1.0`。在隐私、导入稳定性、迁移与签名体系进一步完善前，不建议公开分发。
