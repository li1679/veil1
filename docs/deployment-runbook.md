# Veil 全新部署

使用空 D1、专用 R2 桶和可配置邮件路由的域名。不要把旧实例 D1 直接绑定到此版本。

## 1. 资源和密钥

保留 [wrangler.toml](../wrangler.toml) 中的绑定名称、构建命令、定时任务与 Durable Objects migration：

| 名称 | 内容 |
| --- | --- |
| TEMP_MAIL_DB | D1，邮箱、消息、用户、用户邮箱关联、发件记录、原件删除队列 |
| MAIL_EML | R2，保存完整 EML |
| ASSETS | public/ 静态资源 |
| SECURITY_RATE_LIMITER | Durable Object，生产共享限流计数；仅 localhost 可用内存替代 |

必填 Secrets：`MAIL_DOMAIN`（多域名用逗号分隔）、`ADMIN_PASSWORD`、`JWT_TOKEN`（独立随机会话签名密钥）。管理员名由 `ADMIN_NAME` 设置，默认 admin。

脚本操作全套业务另设一个随机的 `ROOT_ADMIN_TOKEN`。只在可信后端持有。前端使用 Cookie；不要把此密钥放在 public/、URL、截图、脚本仓库或第三方服务中。不要将其与 JWT_TOKEN、管理员密码或其他用途的密钥复用。

可选：

- `PUBLIC_API_KEY`：仅授予公共取码、创建和域名查询能力；`RECEIVE_TOKEN`：只授予第三方注入能力。自己使用管理密钥时不需要配置这两项。
- `RESEND_API_KEY`：发件服务。使用单一密钥、逗号分隔 `domain=key` 或 JSON 域名映射，详见 [发件配置](resend.md)。
- `MAILBOX_PASSWORD_KEY`：邮箱密码展示所用的加密密钥；未设置时使用 JWT_TOKEN。已保存的密码需同一加密密钥才能恢复。
- 如开启人机验证，同时配置 `TURNSTILE_SITE_KEY`（公开站点标识）和 `TURNSTILE_SECRET_KEY`（私密校验密钥）。登录页收到公开标识后才按需加载 [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/)。未启用时不请求第三方脚本。

## 2. 部署方式二选一

### GitHub Actions

使用仓库中的 `.github/workflows/deploy.yml`，保持 Worker 名为 veil。设置 GitHub Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`VEIL_ADMIN_PASSWORD`、`VEIL_ROOT_ADMIN_TOKEN`；仓库变量 `VEIL_MAIL_DOMAINS` 填写收件域名。工作流初次部署会生成会话签名密钥。后续部署若保留 VEIL_ROOT_ADMIN_TOKEN，会把它同步为 Worker 的 ROOT_ADMIN_TOKEN；请在 GitHub 中轮换，避免不同部署源覆盖。

工作流支持从 `main` 手动运行。推送到 `main` 时，若改动涉及 `src/`、`public/`、`rust/email-mime/`、`wrangler.toml` 或部署工作流本身，也会自动部署。**已有线上实例时，先确认目标 Worker 和空 D1 的绑定，再触发发布。** 工作流先编译 Rust 并检查邮件核心和 API，再由 Wrangler 部署。若账号不支持自动创建资源，先在控制台建立并把 database_id 和 bucket_name 填入配置。所用 API Token 需有相关资源的部署权限。

### 本机 Wrangler

在包含 wrangler.toml 的目录下执行。准备 Rust stable（支持 Edition 2024）、Wrangler 及已登录的 Cloudflare 账号。

```bash
rustup target add wasm32-unknown-unknown
wrangler login
wrangler d1 create veil_db
wrangler r2 bucket create mail-eml
```

把 D1 的 database_id 与 R2 的 bucket_name 填在对应绑定下。用 Dashboard 或 Wrangler 在目标 Worker 配置上面的 Secrets。项目不附带生产密钥。已配置 Worker 时可交互式录入：

```bash
wrangler secret put MAIL_DOMAIN
wrangler secret put ADMIN_PASSWORD
wrangler secret put JWT_TOKEN
wrangler secret put ROOT_ADMIN_TOKEN
wrangler deploy
```

首次部署也可以用 [Wrangler 的 --secrets-file](https://developers.cloudflare.com/workers/configuration/secrets/) 一次传入配置，使用本机私有 JSON，不要将密钥文件提交至仓库。当前 wrangler.toml 声明了 secrets.required，本地开发时若要读取 .dev.vars 中的可选密钥，需使用不含 secrets.required 的本地专用配置。

空库首次请求时批量建表。也可在首次请求前手动执行 `wrangler d1 execute veil_db --remote --file=./d1-init.sql`。结构定义来自 [databaseSchema.js](../src/databaseSchema.js)，已有同名但定义不同的表或索引会使初始化失败。

## 3. 接收邮件与核验

在 Cloudflare 域名的 Email Routing 中启用邮件路由，将 Catch-all 指向新 Worker。确认 `GET /api/health` 返回 ok:true，使用管理密钥请求 `GET /api/public/api-key/info` 确认 access:admin。用 [API 快速示例](api.md) 创建邮箱，再从其他邮箱发送一封带验证码的邮件，确认邮件列表、正文、验证码和原件可读。发件需另行验证 Resend 域名。

## 4. 运维

- 定时任务默认每 6 小时一次；`CLEANUP_MAX_RUNTIME_MS` 默认 25000，`CLEANUP_MAILBOX_BATCH_SIZE` 默认 50，`CLEANUP_MESSAGE_BATCH_SIZE` 默认 200。在时间和轮次预算内分批处理。邮件删除后原件引用在同一事务进入 r2_delete_queue，R2 删除失败保留队列，下一轮继续。
- 查看 Workers Logs 中的 `TTL Cleanup completed` 或 `TTL Cleanup incomplete`。限流返回 429 和 Retry-After。生产环境缺少限流绑定时，敏感接口返回 503。
- 后续发布有问题时回滚至同一数据库结构的 Worker 版本；保留 D1、R2 和密钥。回滚代码不能恢复已永久删除的数据。
