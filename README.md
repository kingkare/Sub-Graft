<div align="center">
  <p>
    <img src="public/favicon.svg" width="84" height="84" alt="SubGraft" />
  </p>

  <h1><b>SubGraft</b></h1>

  <p>
    <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/Fallensakura715/Sub-Graft/tree/deploy-workers-full"><img src="https://deploy.workers.cloudflare.com/button" height="32" alt="Deploy to Cloudflare" /></a>
    &nbsp;
    <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFallensakura715%2FSub-Graft&project-name=subgraft&repository-name=subgraft&env=SUBGRAFT_STORAGE_KEY,SUBGRAFT_PUBLIC&envDescription=SUBGRAFT_STORAGE_KEY%20%E5%A1%AB%E5%86%99%E8%87%B3%E5%B0%91%2032%20%E4%BD%8D%E9%9A%8F%E6%9C%BA%E5%AF%86%E9%92%A5%EF%BC%9BSUBGRAFT_PUBLIC%20%E8%87%AA%E7%94%A8%E5%A1%AB%200&stores=%5B%7B%22type%22%3A%22postgres%22%7D%5D"><img src="https://vercel.com/button" height="32" alt="Deploy with Vercel" /></a>
    &nbsp;
    <a href="https://railway.com/new/github?repo=https://github.com/Fallensakura715/Sub-Graft"><img src="https://railway.com/button.svg" height="32" alt="Deploy on Railway" /></a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-111827?style=flat-square&logo=gnu&logoColor=white" alt="License: AGPL-3.0" /></a>
    <img src="https://img.shields.io/badge/Vue-3.5-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" alt="Vue 3.5" />
    <img src="https://img.shields.io/badge/Vite-6-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 6" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4" />
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A524.11-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 24.11" />
    <img src="https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/Vercel-000000?style=flat-square&logo=vercel&logoColor=white" alt="Vercel" />
    <img src="https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  </p>
</div>

SubGraft 编辑结构化配置并编译为 Clash YAML、sing-box 1.15 JSON、Loon CONF、Quantumult X CONF、Shadowrocket CONF 或 Xray JSON。每个客户端均有「完整分流+去广告」和「默认分流」两套内置配置模板。选中模板会载入该模板的配置。自己的配置可保存为个人模板。

## 一键部署

支持 **纯后端**、**纯前端** 与 **前后端合并（Full）** 三种拆包形态：纯后端不安装前端依赖、不打包静态资源；纯前端不含任何 Serverless Function。

### 一键部署入口

存储方式可以通过设置环境变量自由组合，以下是推荐的组合以及懒人部署版：

Cloudflare Workers 推荐直接点击下方 **Deploy to Cloudflare** 一键部署（自动预填命令、绑定 D1 并在部署页填写密钥，新建仓库可勾 **Private**）；如需保留 Fork 以便后续 **Sync fork** 更新，也可 [Fork 本项目](https://github.com/Fallensakura715/Sub-Graft/fork) 后在 [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) 导入部署（详见下方 [Cloudflare Workers 说明](#cloudflare-workersd1--turso-libsql--postgresql)）。

| 形态       | 平台                        | 体积特点                                | 一键部署                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **仅后端**  | Cloudflare Workers + D1   | 无前端、无 `postgres` 依赖、D1 自动建表         | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Fallensakura715/Sub-Graft/tree/deploy-workers-backend)<br>或 [Fork `main`](https://github.com/Fallensakura715/Sub-Graft/fork) → [Cloudflare 导入](#cloudflare-workersd1--turso-libsql--postgresql)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **仅后端**  | Vercel + PostgreSQL       | 无 Vite、无 `dist/`、单精简 Function       | [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFallensakura715%2FSub-Graft%2Ftree%2Fdeploy-vercel-backend&project-name=subgraft-backend&repository-name=subgraft-backend&env=SUBGRAFT_STORAGE_KEY,SUBGRAFT_ALLOWED_ORIGINS,SUBGRAFT_PUBLIC&envDescription=SUBGRAFT_STORAGE_KEY%20%E5%A1%AB%E5%86%99%E8%87%B3%E5%B0%91%2032%20%E4%BD%8D%E9%9A%8F%E6%9C%BA%E5%AF%86%E9%92%A5%EF%BC%9BSUBGRAFT_ALLOWED_ORIGINS%20%E5%A1%AB%E5%89%8D%E7%AB%AF%E5%9F%9F%E5%90%8D%E6%88%96%20*%EF%BC%9BSUBGRAFT_PUBLIC%20%E8%87%AA%E7%94%A8%E5%A1%AB%200&stores=%5B%7B%22type%22%3A%22postgres%22%7D%5D) |
| **仅后端**  | Docker / GHCR             | 仅 4 个后端依赖，无前端与 Schema               | `ghcr.io/fallensakura715/sub-graft:backend` / [docker-compose.backend.yml](docker-compose.backend.yml)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **仅后端**  | Railway (Docker)          | 零构建拉取镜像或精简 Dockerfile               | 见下方 [Railway (Docker)](#railway-docker)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **仅前端**  | Cloudflare Workers Assets | 纯静态 `dist/`，0 个 Worker 函数           | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Fallensakura715/Sub-Graft/tree/deploy-frontend)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **仅前端**  | Vercel 静态托管               | 纯静态 `dist/`，0 个 Serverless Function | [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFallensakura715%2FSub-Graft%2Ftree%2Fdeploy-frontend&project-name=subgraft-web&repository-name=subgraft-web)                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **仅前端**  | GitHub Pages              | 自动适配仓库子路径                           | Fork 本项目后手动运行 Actions 中的 **Deploy Static Frontend to GitHub Pages**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **合并全栈** | Cloudflare Workers + D1   | 前端静态资源 + Worker API，D1 自动建表         | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Fallensakura715/Sub-Graft/tree/deploy-workers-full)<br>或 [Fork `main`](https://github.com/Fallensakura715/Sub-Graft/fork) → [Cloudflare 导入](https://dash.cloudflare.com/?to=/:account/workers-and-pages)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **合并全栈** | Vercel + PostgreSQL       | Vite 前端 + Node Function             | [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FFallensakura715%2FSub-Graft&project-name=subgraft&repository-name=subgraft&env=SUBGRAFT_STORAGE_KEY,SUBGRAFT_PUBLIC&envDescription=SUBGRAFT_STORAGE_KEY%20%E5%A1%AB%E5%86%99%E8%87%B3%E5%B0%91%2032%20%E4%BD%8D%E9%9A%8F%E6%9C%BA%E5%AF%86%E9%92%A5%EF%BC%9BSUBGRAFT_PUBLIC%20%E8%87%AA%E7%94%A8%E5%A1%AB%200&stores=%5B%7B%22type%22%3A%22postgres%22%7D%5D)                                                                                                                                                                       |
| **合并全栈** | Railway (Docker)          | Dockerfile 构建，内置 `/api/health` 探活   | [![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/github?repo=https://github.com/Fallensakura715/Sub-Graft)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **合并全栈** | Docker / GHCR             | 多阶段精简镜像，默认内置 SQLite                 | `ghcr.io/fallensakura715/sub-graft:latest` / [docker-compose.yml](docker-compose.yml)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### 纯前端连接自建后端

- 纯前端部署默认启用 `VITE_SUBGRAFT_FRONTEND_ONLY=1`：首次打开页面会自动弹出连接向导，直接填写你的 Workers / Vercel / Docker / Railway 后端地址即可使用。
- 支持通过 URL 参数 `https://你的前端域名/?backend=https://你的后端域名` 快速预填后端地址（经弹窗确认后生效）。
- 如需将纯前端固定绑定到指定后端，构建时设置 `VITE_SUBGRAFT_BACKEND_URL` 和可选的 `VITE_SUBGRAFT_BACKEND_NAME` 即可。

## 本地运行

需要 Node.js 24.11 或更新版本及 pnpm 11.25。

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm build
pnpm start          # 合并全栈（API + 前端）
pnpm start:backend  # 仅启动纯后端 API
```

开发和生产页面默认位于 `http://127.0.0.1:3210`。开发环境的 API 监听 3211，由 Vite 代理。部署选项见 `.env.example`。本地可复制成 `.env`，`pnpm dev`、`pnpm start` 和 `pnpm start:backend` 会在启动时读取。修改 `.env` 后重启 SubGraft。发布主库及本地加密密钥默认写入 `.runtime`。备份 SQLite 文件时应同时备份相邻的 `.key` 或部署环境中的加密密钥。

`VITE_SUBGRAFT_BACKEND_NAME` 和 `VITE_SUBGRAFT_BACKEND_URL` 设置内置后端的公开名称和 API 站点地址。URL 填 HTTP(S) 站点地址，例如 `https://api.example.com`。变量留空时，合并模式默认使用当前页面的站点地址；若同时设置 `VITE_SUBGRAFT_FRONTEND_ONLY=1`，则不注入内置后端，进入纯前端模式。如果前端与 API 使用不同站点，在后端的 `SUBGRAFT_ALLOWED_ORIGINS` 中加入前端站点地址（支持逗号分隔、自动去除末尾斜杠，纯后端也可设为 `*`）。

首次打开页面时可以选择内置后端或填写自定义后端。确认使用内置后端时，页面会根据后端设置显示人机验证。勾选「不再提示」并完成选择后，下次直接进入首页。需要验证的操作会在点击时提示，例如刷新远程订阅、远程预览和首次生成拉取链接。

## Clash 订阅节点名前后缀

在「策略组 → 远程代理」展开某条订阅的「节点覆写」，可以单独设置节点名前后缀。默认关闭，不添加前后缀；「重复节点」仅在内嵌模式下可选，只对同名订阅节点生效；「开启」对该订阅的所有节点生效。开启后，前缀留空会使用 `[订阅名]`，填写的前缀和后缀可以同时生效。远程模式使用原生 `additional-prefix` / `additional-suffix`，不需要提前拉取订阅。

直接编辑受支持的 YAML 前后缀字段会同步到表单。含自定义字段、以整段 YAML 保留的配置不再由前后缀控件改写；请在 YAML 中直接维护这些值。

## 发布与管理

1. 添加上游订阅或手工节点，按需编辑所选客户端。
2. 点击「生成链接」，使用所选后端的默认发布存储。后端要求人机验证时，验证组件会出现在首页。生成的 `/s/<token>` 链接可直接导入客户端。
3. 同一套配置在同一后端使用一个管理令牌。六个客户端各自发布，各有独立订阅链接。「更新配置」沿用原链接。在「设置 → 令牌同步 → 管理发布」选中客户端后点「换发当前链接」，旧链接立即失效。
4. 在另一台设备上选择同一发布后端，输入管理令牌并点击「使用令牌并同步配置」，可载入所有已发布客户端的配置和链接。令牌会存入当前浏览器。「换发管理令牌」会使旧管理令牌失效，现有配置和订阅链接继续有效。

更新订阅时，后端对每个上游链接拉取一次，并加密保存一份订阅原文及流量信息。六端的节点列表从同一份快照按各端兼容的协议转换。Clash、Loon 和 Quantumult X 的发布配置保留上游订阅链接，由客户端直接拉取。Clash 策略组通过 use 引用 proxy-providers。sing-box、Shadowrocket 和 Xray 的发布配置包含转换后的节点。各客户端的手工导入节点均写入配置。可以在策略组或 Xray 的负载均衡器中选择节点来源，并按节点名称填写包含和排除正则。后端支持 Base64 节点订阅，节点导入也可粘贴 Base64 内容。客户端统计头会在只有一个来源且上游提供统计时透传。

生成链接或更新配置时，后端加密保存拉取令牌、上游链接和发布配置。打开或刷新网页时，已关联的发布自动同步链接、订阅和流量信息。网页同步、预览及客户端拉取都会复用缓存窗口内的上游快照（自用模式默认 `SUBGRAFT_REFRESH_SECONDS=0` 即时刷新，公共模式默认 60 秒）。点击「更新订阅」可立即刷新快照。

每份发布保留当前配置及最近一次成功产物。生成失败时，有成功产物可供回退。首次构建失败返回 503。所有拉取响应均使用 `Cache-Control: no-store`。

## 安全与脱敏

- **统一敏感信息脱敏**：本地存储、普通项目备份和公开模板统一通过 `src/shared/model/secrets.js` 剔除上游订阅地址、节点、敏感键值、管理密码、入站/出站凭据与 MITM 证书口令。完整迁移请使用 Base64 备份（非加密）。
- **规则集与上游地址校验**：远程规则集拉取仅允许白名单 GitHub 仓库路径，并拒绝路径穿越与查询参数；上游订阅拉取强制公开地址与重定向校验。
- **CSP 与访问防护**：Node、Vercel、Cloudflare Workers 及静态托管 `public/_headers` 统一返回严格 CSP（阻止内联脚本与 `<style>` 标签，仅允许运行时动态 `style` 属性）及 `Referrer-Policy: no-referrer`。限流和 Turnstile 的源码位于 `deploy/private-protection/`，启用后覆盖全部高开销 `/api/*` 接口；默认公开构建的 Vercel 函数、Worker、精简部署分支与 Docker 镜像均不包含私有防护模块，发布数量和存储容量上限仍由核心服务执行。启用方法见[部署防护说明](deploy/private-protection/README.md)。

## 存储

| 选择                 | 配置和产物的存放位置                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| 默认                 | 使用部署者配置的发布主库。可设置 `SUBGRAFT_DEFAULT_DATABASE_URL` 指定独立 PostgreSQL 库，或设置 `SUBGRAFT_DEFAULT_STORAGE=s3` 使用部署者配置的私有桶 |
| S3 兼容 API          | 用户填写端点、私有桶、区域和访问密钥，支持 R2 和 Supabase Storage                                                                      |
| PostgreSQL 数据库 URL | 用户填写包含数据库名、角色和密码的连接 URL（Workers 精简纯后端分支默认关闭以减小体积）                                                                |
| D1                 | 仅 Cloudflare Workers 部署方式支持，数据数据存放于 Cloudflare D1                                                                |

主库保存发布索引、令牌摘要和加密后的连接凭据。配置、上游订阅和产物在保存前加密。远端存储切换保留链接。撤销、过期和迁移产生的远端对象由清理任务重试删除。请为发布后端分配专用桶或前缀的读、写、删权限。用户自带存储与主库发布共享发布名额。使用公共后端编译时，后端可在运行时读取节点和配置。

部署者设置 `SUBGRAFT_DEFAULT_DATABASE_URL` 时，在该连接串指定的数据库执行 `deploy/user-supabase.sql`，再将连接串保存到服务端 Secrets。这个数据库保存选择「默认」的发布配置、上游订阅与编译产物。新发布直接写入该库，已有的默认发布在点击「更新配置」时迁移，原拉取链接继续可用。

自带 PostgreSQL 支持 Supabase、Neon 和部署者通过 `SUBGRAFT_POSTGRES_STORAGE_HOSTS` 加入的主机。连接需能从发布后端访问并通过 TLS 证书校验，端口为 5432 或 6543。常见的 `sslmode=require` 可以保留，后端始终校验证书和主机名。连接串的其他查询参数不适用。按 `deploy/user-supabase.sql` 在 URL 指定的数据库建表并用专用角色连接。

添加或编辑后端时，「测试连接」和「保存并使用」会验证所选发布存储。独立数据库和对象存储使用临时对象检查写入、读回和删除权限。

发送存储凭据应使用 HTTPS。加密使用 AES-256-GCM，`SUBGRAFT_STORAGE_KEY` 支持以下任一格式：

- 32 字节 Base64（例如 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`）
- 64 位 Hex（例如 `openssl rand -hex 32`）
- 任意长度不少于 32 个字符的高熵随机字符串（内部通过 HKDF-SHA256 派生 32 字节密钥）

密钥应存入部署平台的 Secrets，并在重部署时保留。

## Cloudflare Workers（D1 / Turso libSQL / PostgreSQL）

- **一键部署（最省心，推荐）**：直接点击上方 **Workers 仅后端**、**Workers 仅前端** 或 **Workers 合并全栈** 的 **Deploy to Cloudflare** 按钮（首次使用按 Cloudflare 平台要求授权连接 GitHub/GitLab，可将新建仓库设为 **Private** 避免占用公开主页）。Cloudflare 会自动拉取对应部署分支、在部署页直接提供 `SUBGRAFT_STORAGE_KEY` 密钥输入框，并自动创建与绑定名为 `DB` 的 D1 数据库；**首次收到请求时自动完成建表，无需手动执行 SQL**；`SUBGRAFT_PUBLIC_URL` 可留空（默认自动取 Worker 访问域名）。
- **Fork `main` 导入部署（不新建额外仓库、支持一键 Sync fork 更新）**：
  1. 直接 [Fork 本仓库](https://github.com/Fallensakura715/Sub-Graft/fork)（保持默认仅复制 `main` 分支即可），进入 Cloudflare Dashboard 的 [**Workers & Pages**](https://dash.cloudflare.com/?to=/:account/workers-and-pages) → **Create → Import a repository** 选择你的 Fork。
  2. **合并全栈版**：保持默认配置（自动使用根目录 `wrangler.toml`，Build command 留空、Deploy command 为 `npx wrangler deploy`）直接部署即可。
  3. **仅后端版**：在导入页将 **Project / Worker name** 设为 `subgraft-backend`、**Build command** 留空、**Deploy command** 改为 `npx wrangler deploy -c wrangler.backend.toml`（直接打包 `workers.backend.js`，不构建前端也不引入 `postgres`）。
  4. 部署完成后在 Worker 的 **Settings → Variables and Secrets** 中添加 `SUBGRAFT_STORAGE_KEY`（D1 数据库 `DB` 会按配置文件自动创建，首次请求自动建表）。后续更新只需在 GitHub 点一次 **Sync fork → Update branch**，Cloudflare 会自动重新构建部署。
  > 说明：Cloudflare Workers 导入已有仓库时固定从默认分支创建，且 Worker 名称须与配置文件中的 `name` 一致，因此不要先按 `main` 部署后再去设置里改切 `deploy-workers-backend` 分支。如确实想导入 `deploy-frontend` 等精简分支，需先在 Fork 仓库的 GitHub **Settings → General → Default branch** 中切换默认分支后再导入。
- **本地 CLI 部署**：
  - 合并版：`pnpm dlx wrangler deploy`（使用 `wrangler.toml`，自动执行 `pnpm build && node src/scripts/prepare-worker.mjs`）
  - 仅后端：`pnpm dlx wrangler deploy -c wrangler.backend.toml`（使用 `workers.backend.js`，不含前端静态资源和 `postgres` 依赖）
  - **可选其他 SQL 主库（可替代 D1）**：
    - **Turso / libSQL**（全栈版和精简纯后端均支持，零额外依赖）：设置 `SUBGRAFT_DATABASE_URL=libsql://...`（或 `TURSO_DATABASE_URL`）和 `SUBGRAFT_DATABASE_AUTH_TOKEN`（或 `TURSO_AUTH_TOKEN`），可省略 `DB` 绑定（若同时存在 `DB` 绑定，配置外部 SQL URL 时优先使用外部主库，也可通过 `SUBGRAFT_DB_DRIVER=d1|libsql|postgres` 显式指定）。
    - **Neon PostgreSQL**（全栈版和精简纯后端均支持，走 HTTPS `/sql`，零 TCP 依赖）：设置 `SUBGRAFT_DATABASE_URL=postgresql://...@*.neon.tech/...`。
    - **任意 PostgreSQL / Cloudflare Hyperdrive**（全栈版 `workers.js` 支持）：设置 `SUBGRAFT_DATABASE_URL=postgresql://...` 或绑定 `HYPERDRIVE`。
  - 如需手动初始化或查看 SQL：5 张主表位于 `src/server/storage/schema.sql`，D1 通用分块表 `subgraft_blob` 位于 `deploy/d1-objects.sql`。

## Vercel + PostgreSQL

- **一键部署（推荐）**：点击上方 **Vercel 仅后端**（`deploy-vercel-backend` 分支，无 Vite、无 `dist/`）或 **Vercel 合并全栈** 按钮：
  1. 在向导中添加 PostgreSQL 数据库集成（后端自动兼容 `SUBGRAFT_DATABASE_URL`、`POSTGRES_URL` 与 `DATABASE_URL`，首次启动自动建表并开启 RLS）。
  2. 填写 `SUBGRAFT_STORAGE_KEY`（≥32 字符随机密钥或 32 字节 Base64），自用设 `SUBGRAFT_PUBLIC=0`；纯后端设置 `SUBGRAFT_ALLOWED_ORIGINS`（前端域名或 `*`）。
  3. `SUBGRAFT_PUBLIC_URL` 默认自动读取 Vercel 平台域名（`VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL`），绑定自定义域名后按需填写即可；`CRON_SECRET` 用于每日 `/api/cleanup` 定时任务鉴权。
- **高级防护**：自用合并部署可在 Vercel Production 环境设置 `SUBGRAFT_PROTECTION=1`、`SUBGRAFT_RATE_LIMIT=1`、`SUBGRAFT_TURNSTILE=1`、`TURNSTILE_SITE_KEY` 和 `TURNSTILE_SECRET_KEY` 后重新部署（公开部署入口和精简分支均不包含 `deploy/private-protection/`）。

## Docker / Docker Compose

GHCR 自动发布双架构（`linux/amd64`、`linux/arm64`）镜像：

- **合并全栈版**：`ghcr.io/fallensakura715/sub-graft:latest`（以及 `:full`、`:vX.Y.Z`）
- **纯后端精简版**：`ghcr.io/fallensakura715/sub-graft:backend`（以及 `:vX.Y.Z-backend`，无前端静态资源与开发依赖，默认 `SUBGRAFT_ALLOWED_ORIGINS=*`）

```sh
# 一行启动纯后端（SQLite 自动建表并生成持久化密钥，无需额外环境变量）
docker run -d --restart unless-stopped -p 127.0.0.1:3210:3210 -v subgraft-data:/data \
  --name subgraft-backend ghcr.io/fallensakura715/sub-graft:backend

# 一行启动合并全栈版
docker run -d --restart unless-stopped -p 127.0.0.1:3210:3210 -v subgraft-data:/data \
  --name subgraft ghcr.io/fallensakura715/sub-graft:latest
```

也可直接使用仓库自带的 `docker-compose.backend.yml`（纯后端）或 `docker-compose.yml`（全栈）：

```sh
docker compose -f docker-compose.backend.yml up -d   # 纯后端
docker compose up -d                                 # 合并全栈
```

本地自构建支持多 Target：

```sh
docker build --target backend -t subgraft:backend .  # 纯后端（不安装前端依赖、不构建 dist）
docker build --target full -t subgraft:latest .      # 合并全栈
```

## Railway (Docker)

- **合并全栈一键部署**：点击顶部 **Deploy on Railway** 按钮，Railway 会读取 `railway.json` 与多阶段 `Dockerfile` 自动构建并通过 `/api/health` 探活。
- **纯后端一键部署（两种方式）**：
  1. **零构建直接部署 GHCR 镜像（推荐）**：在 Railway 新建服务选择 **Deploy a Docker Image**，镜像填 `ghcr.io/fallensakura715/sub-graft:backend`，挂载 Volume 到 `/data` 并生成公网域名即可（已默认 `SUBGRAFT_ALLOWED_ORIGINS=*`）。
  2. **从 GitHub 源码构建**：在 Railway 中添加环境变量 `RAILWAY_DOCKERFILE_PATH=deploy/docker/Dockerfile.backend`（或直接连接 `deploy-docker-backend` 分支），构建时不会下载前端依赖或打包静态页面。
- Railway 平台会自动注入 `PORT` 与 `RAILWAY_PUBLIC_DOMAIN`（自动推导 `SUBGRAFT_PUBLIC_URL`）；挂载 Volume 到 `/data` 可直接用 SQLite，或附加 Railway PostgreSQL 插件（自动识别 `DATABASE_URL`）。

## 节点解析

SubGraft 使用固定版本的 Sub-Store 官方独立模块，并为 Xray 节点转换出站配置。同名节点在合并时追加来源名，同一来源重名时追加序号。许可、源码与校验值见 `src/server/vendor/NOTICE.md`。

## License

本项目基于 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 开源发布。第三方组件与图标许可说明分别见 [src/server/vendor/NOTICE.md](src/server/vendor/NOTICE.md) 与 [public/client-icons/SOURCES.md](public/client-icons/SOURCES.md)。

## Credits

- [Sub-Store](https://github.com/sub-store-org/Sub-Store)
- [GUI-for-Cores](https://github.com/GUI-for-Cores)
- [Linux Do](https://linux.do)