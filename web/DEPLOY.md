# Second Brain 部署与试用

学校公开页面只显示作品提交和预览，尚未确认是否为组员开放了作品级反向代理。不要把学校域名的 `/api` 当成自己的 API。

## 云端（保留原有界面）

在有权限的 Node.js 24 主机部署仓库的 web-account 分支。构建命令：

```sh
pnpm install --frozen-lockfile
pnpm exec vite build --config web/vite.config.ts
```

启动命令：`node --experimental-strip-types web/build-server.ts`。

- 反代或平台外部服务：设置 `SECOND_BRAIN_BIND=0.0.0.0`，按宿主要求设置 `PORT`。已有自管 HTTPS 反代且同机时可保持默认回环监听。
- `SECOND_BRAIN_ORIGIN`：实际 HTTPS 源（协议及域名，不含子目录）。反代应将该站点的 HTML、静态资源及 `/api/` 一并转发，保持浏览器的 Origin。
- `SECOND_BRAIN_DATA`：持久卷的绝对路径。SQLite 账号库、每用户资料文件及知识库都写入这里。只开一个服务实例；备份时用 SQLite 一致性备份或停写后备份整个目录。
- `SECOND_BRAIN_REGISTRATION`：默认允许注册，每个新账号为空库；仅试用阶段可在创建账号后设为 `closed` 并重启。不要把口令放进源码、ZIP、环境文件或日志。
- 健康检查：`GET /healthz`。交付前用两台设备确认登录、数据持久化与用户隔离，并重启服务检查存储。

## 学校只能上传静态页面时

把真正的 Second Brain 前后端放在同一个 HTTPS 源，在学校作品页放该站点的普通顶层链接。如果作业只收 ZIP，可上传一个包含该链接的入口页（须得到老师认可）。界面仍使用原桌面版，只是由该 HTTPS 源打开。不要在学校页面内以跨站 Cookie 登录；也不要填写学校账号密码。

如果必须在学校域名下操作、不能跳出，需要学校管理员提供专用子域名或校方认可的反向代理。没有这些权限时，单靠上传前端 ZIP 无法运行独立的服务端账号数据库。
