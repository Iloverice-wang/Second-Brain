# 知迹 · 软件工程课程验收

知识网络迭代版 · Apple Silicon Mac · Node 24.15.0 · Electron 43.4.0

**目标**：把一次阅读变成可追溯、能联想、可以主动回忆的知识，而不是多存一个链接。原始资料、候选卡和正式知识分开；用户确认才写入知识卡，完成学习后才进入复习计划。

## 三分钟演示

1. 打开「知迹课程版」。首次启动只有教学资料，不用展示自己的论文、聊天或账号。首页可看到一条到期复习。
2. 搜索 `Speculative Decoding`，打开「投机解码」。对照两份教学资料：在「专注阅读 → 来源对照」查看加速条件和因果掩码，展开「对照摘录」核对原话。点「修订」看第二版增加了什么。
3. 回到「正文」，查看「投机解码依赖因果注意力」的出处，点「更新关系」。退出专注阅读，选「草稿模型 → 查路径」，找「因果注意力」。请按标出的方向读：投机解码使用草稿模型，同时依赖因果注意力，不代表草稿模型本身直接依赖这张卡。
4. 在「复习」先自己回答，再点「看知识卡」、选择「有些模糊」。重启后观察首页「接下来学什么」的巩固、前置建议；今天复习过的卡不会重复计入任务。
5. 可选：导入可公开演示的 PDF，切换中英文，查看原页。已连接 AI 时，引用正文提问，选中回答的一部分或整理整条回答，确认后补充已有卡。选「整理并完成」，勾选真正学到的知识点。

示例只在新建课程库时写入。旧库不重置，已经确认的关系不会重复建议，过往没有记录贡献来源的版本只保留历史正文，不猜测出处。

## 实现与验收范围

| 用户需求 | 实现方式 | 验收方式 |
| --- | --- | --- |
| 微信公众号、小红书、抖音 | 首页接受分享文字与链接；在应用内浏览并归档可见内容，优先匹配分享项，保存图文、视频或页面所提供的字幕 | 本地样本及公开链接分项实测，详见下表；真实登录态需另验 |
| 论文 | OpenAlex、arXiv 标题优先、编号直达；本地 PDF 内容去重，版面提取、图片和 OCR 回退 | 真实标题检索；下载、重排、图表、引用与译文使用测试服务器和构造 PDF |
| 翻译与问答 | 一段一存，失败保留原文；一般错误继续后文，认证或限流暂停。Codex、云端兼容 API 或用户启动的本机兼容服务 | 模拟对话、密钥隔离、限流续译、控制字符修复；另测本机 Codex 的合成问题 |
| 知识库 | SQLite + FTS，标题、别名、正文、译文；用户确认合并，保留版本及出处 | 测中文子串、别名查找、不同概念不误合并、跨会话持久化 |
| 多来源知识卡 | 每次保存记录版本，按来源分开显示贡献与摘录。深化时要求模型区分条件和分歧，核对后才能采用 | 测同一来源反复补充、跨来源、旧库、来源移除、模拟模型请求及未确认不覆盖 |
| 知识网络 | 从明确表述提出依赖、演进、使用、对照线索，确认后才写入。对已有边双向查找最短路径，逐段说明方向 | 测别名冲突、否定句、反向关系、环路、不可达、并发编辑、10 邻居首屏 |
| 学习建议 | 近 30 天的阅读、学习和最近一次自评，结合已有关系给出至多三项建议。同一三级分类至少两份不同资料才触发研究方向推荐 | 测去重、过期、弱项消除、未学习卡及不改变到期计划 |
| 每日复习 | 根据学习记录生成到期队列，受每日目标限制；先回忆，再看答案和上次作答。评分按钮预告下次间隔 | 测本地日期、重复评分、揭晓前不显示历史答案、间隔变化、复习记录回跳和重启持久化 |

## 架构与数据

React 界面通过 preload 定义的 IPC 接口请求 Electron 主进程。SourceService 负责归档和资源文件，PaperService 负责搜索、下载和翻译调度，AiService 负责模型适配，ZhijiDatabase 负责事务和搜索索引。知识卡和来源多对多；卡片修订、卡间关系、学习记录、复习记录分别保存。论文以来源 ID 关联元数据、页和文本块。旧版数据库首次导入本地论文时在事务内升级；旧版论文按打开时机重建版面，重建前保留已有翻译快照。

课程版使用独立的 `zhiji-course-demo` 数据目录，测试使用临时目录。请勿将个人库、密钥、Cookie、聊天导出或网站截图作为提交材料。首次运行时内置的知识卡是手写教学样例，不是在线模型效果证明。

## 复现

安装 Node.js 24、pnpm、Xcode Command Line Tools 后，在项目根目录逐条运行：

```sh
pnpm install --frozen-lockfile
pnpm native:icon
pnpm native:ocr
pnpm native:speech
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --no-cache
pnpm build
ZHIJI_AI_API_KEY='' ZHIJI_AI_PROVIDER=api pnpm exec playwright test --workers=1 --timeout=45000
pnpm course
```

退出后打包并测试独立应用。使用本机已安装的 Electron，避免重新下载。

```sh
pnpm pack:course --config.npmRebuild=false --config.electronDist=node_modules/electron/dist
codesign --verify --deep --strict --verbose=1 dist-course/mac-arm64/知迹课程版.app
ZHIJI_COURSE_EXECUTABLE="$PWD/dist-course/mac-arm64/知迹课程版.app/Contents/MacOS/知迹课程版" pnpm exec playwright test tests/e2e/course.spec.ts --workers=1 --output=course-results --timeout=40000
```

联网测试默认关闭。第二条需要本机已登录 Codex，会发送合成问题并可能消耗额度。

```sh
ZHIJI_TEST_PAPER_NETWORK=1 pnpm exec vitest run src/main/paper-service.test.ts -t 'metadata online'
ZHIJI_TEST_LOCAL_CODEX=1 pnpm exec vitest run src/main/ai-service.test.ts -t 'installed Codex'
```

## 真实公开链接抽测（非模拟页）

隔离用户目录，从首页打开公开链接，未导入个人账号或 Cookie。AI 组使用本机已登录的 Codex，确认前检查正式库为空，确认后查第一张卡的检索命中、来源 ID、学习次数和下次复习时间。图片数为阅读页本地资源引用数，不代表已逐张核对像素。每行是独立抽测，不合并计算成功率。

| 实测样本 | 得到的内容 | 结果与限制 |
| --- | --- | --- |
| [公众号 GEN-1.5](https://mp.weixin.qq.com/s/DhJCHfMmBJWmBXabUZaXhg) | 302 字符，2 个 AI 草稿（GEN-1.5、机器人单次演示学习） | 通过界面确认，首卡 667 字符，检索、来源、学习 1 次和复习计划均通过 |
| [公众号长文](https://mp.weixin.qq.com/s/Zt3waDQU9-XLILNajHsC-Q) | 12,477 字符，27 个本地图片引用、0 个远程图片引用 | 只核对归档，未对该文再跑 AI |
| [抖音作品](https://www.douyin.com/video/7708575824399691434) | 一次匹配到 127 字符的作品文案，生成「模型训练」卡片，184 字符 | 文案制卡与检索通过。未验证目标视频文件；另一次被重定向到其他作品，不算成功。后加作品 ID 不一致拦截，已跑离线回归，未再线上复测 |
| [小红书笔记](https://xhslink.com/o/lQl4pGkAw8) | 首次 188 字符，模型未返回草稿；另一次 178 字符、1 个本地图片引用 | 只验证了图文归档，未验证制卡成功。[另一条短链](https://xhslink.com/o/4GUbrB6dvLr)遇安全限制 |

上述样本来自暂停输入端前的测试。默认套件不会访问这些链接。可选复测（会发送公开内容至配置的 Codex 服务，可能消耗额度；删去 ZHIJI_LIVE_AI 只测归档）。用 ZHIJI_LIVE_DOUYIN 或 ZHIJI_LIVE_XIAOHONGSHU 指定其他平台。

```sh
ZHIJI_LIVE_WECHAT='https://mp.weixin.qq.com/s/DhJCHfMmBJWmBXabUZaXhg' ZHIJI_LIVE_AI=1 pnpm exec playwright test tests/e2e/social-live.spec.ts --workers=1 --output=course-results/live
```

## 实测记录与限制

- 主进程和界面 TypeScript 检查、生产构建通过。Vitest 19 组、143 项通过，2 项联网检查本轮跳过。本轮不调用个人账号或外部模型，AI 相关测试验证请求内容和交互，不评估实际模型的结论质量。
- 关系线索用本地中英文规则匹配最近 20 次修订里的摘录及正文前 12,000 字符，最多展示 6 条，不是对整篇论文的语义判断。查路径只使用已保存的边，不推导新的因果关系。复习对已确认的关系提问，问题仍适用时，忘记或模糊保留原题，记住后轮换。
- 默认桌面测试不显示窗口。专注读卡可记忆 16–24 px 的字号，Esc 返回图谱。制卡保留中英文别名，仅标记在正文中确实能找到的原文摘录。重复提交整篇分析会复用进行中的任务，AI 深化草稿按卡片隔离，基于旧版本的提交会拒绝覆盖新正文。
- 公开检索实测：OpenAlex 返回 429，原先 arXiv 返回的前十条没有目标论文。修复后搜索 Attention Is All You Need，第一条为同名论文。若外部服务都不可用，输入 arXiv 编号可跳过关键词检索，下载仍需联网；已有 PDF 可直接导入。
- Playwright 10 项桌面测试通过。课程版应用另跑了其中的启动、图谱、复习、重启和本地 PDF 验收。测试 PDF 页面宽 612 点，表格边界为 72 至 540 点；断言最终裁剪包含两侧边缘且表头 Method 没被重复显示为章节。未连接 AI 时保留正文。macOS 本机签名验证通过，未做 Apple 公证。
- [首页](evidence/course-home.png) · [十邻居图谱](evidence/course-map.png) · [专注阅读](evidence/course-reading.png) · [来源对照](evidence/course-compare.png) · [查路径](evidence/course-path.png) · [学习建议](evidence/course-steps.png) · [复习](evidence/course-review.png) · [复习计划](evidence/course-receipt.png) · [未连 AI 时的论文页](evidence/course-paper.png)。截图使用独立测试库。
- 真实平台验收需使用本人可访问的分享链接：分别粘贴三平台分享内容，若出现登录或验证先在原网页操作；归档后核对标题、正文、图片、可用字幕，搜索原文中的独特短语，断网重开检查保存内容。勿把推荐卡、验证码或无权限页面算作成功。未使用个人账号实测各平台受限内容，视频无字幕时不承诺语音转写。
- 样例覆盖不代表任意模板都能准确重排，尤其要抽查双栏跨页段落、无图注插图与扫描件。OCR 依赖本机组件；模型正确性和译文质量需人工复核。
