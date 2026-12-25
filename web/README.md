# Second Brain 网页版

复用桌面版 React 视图、样式及知识库 SQLite 数据层。未登录不挂载工作台；注册后为空库，按服务器验证的账户 ID 分库存储，不读取桌面库。

## 本地运行

在仓库根目录使用 Node.js 24 和 pnpm，依次运行：

```sh
pnpm install --frozen-lockfile
pnpm exec vite build --config web/vite.config.ts
node --experimental-strip-types web/build-server.ts
```

打开 http://127.0.0.1:4174，注册自己的账户。左侧导航下方的账户按钮可添加文字资料、手写卡片、退出。首页可导入 TXT/Markdown。启用前请备份服务端存储目录，不要把数据库、口令或 .env 推送到仓库。

服务只监听本机。部署时将 HTTPS 反代的实际站点源赋给 SECOND_BRAIN_ORIGIN，设置永久数据卷 SECOND_BRAIN_DATA，且必须把 /api/ 请求交给同一服务。不要在不受信任的同源课程路径下直接加载账号页；账户服务宜使用专用站点源。Node 服务和浏览器构建都需要仓库代码。10 MB 静态托管只能放构建产物，不能单独执行账号和数据库。未在校方平台部署。

当前已接入用户、会话、文字来源、知识卡、来源/版本、关系、搜索和复习。迁入的论文可读取已有原页和译文；网页不能新解析或翻译 PDF。Electron 网页容器、外部平台抓取、桌面 AI、微信与原生工具尚未接通网页 API；这些操作不会返回伪造结果。

维护脚本 `web/local-library.ts` 不经 HTTP 暴露。可用 Node.js 24 以本地账户运行 `node --experimental-strip-types web/local-library.ts owner WEB_DATA DESKTOP_DATA` 将桌面 SQLite 备份及关联文件复制到新的 `sb-owner`，不会覆盖现有账户或复制桌面凭据、登录状态和待学习消息；浏览器本地批注不在此次迁移范围。脚本另有 `trial WEB_DATA`，只为已经存在的 `sb-trial` 写入标注了来源的公开论文笔记和知识卡。新注册的其他账号为空库。不要把个人资料副本或专属账号凭据加入仓库。

## 回归测试

请先用独立的临时 SECOND_BRAIN_DATA 启动服务，测试会注册两个新账户并添加一条合成资料。安装 Playwright 的 Chromium 后，运行 `node web/test.cjs`。用例覆盖未登录拒绝、空库、跨账户直接按 ID 查询、跨站请求拒绝、刷新、退出以及登录恢复。不要对实际用户库运行。

密码和会话实现分别参考 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 和 [会话管理指南](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。公开部署前需确认专用 HTTPS 源、持久数据卷、注册策略、备份与限流。
