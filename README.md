# Veil

用自己的域名创建临时邮箱。网页收件箱会把验证码放在邮件旁边，点一下就能复制。写脚本时，可以用一把 API 密钥创建地址、等待新验证码、读取正文或下载 EML 原件。

[部署指南](docs/deployment-runbook.md) · [HTTP API 与 PowerShell 示例](docs/api.md) · [Node.js 客户端](client/veil.mjs) · [配置发件](docs/resend.md) · [性能实测](docs/performance.md)

![Veil 网页：生成邮箱、切换历史地址和复制验证码](docs/images/mailbox.png)

[手机收件箱](docs/images/mobile.png) · [用户管理](docs/images/users.png)

## 用网页收第一封邮件

1. 在「生成配置」选择域名和有效时长，点「立即生成」。默认保留 1 天，也可选 1 小时、3 天或永久。
2. 点「复制」，把地址填到需要接收邮件的地方。点页面上方的邮箱地址可以直接跳到收件箱。
3. 收件箱会自动刷新。点验证码复制，点邮件查看正文。要用回之前的地址，直接在「历史邮箱」里切换。

可以用随机字符、人名或自定义前缀。随机和人名模式支持批量生成，普通用户一次最多 50 个，管理员最多 100 个。普通用户还受账户剩余配额限制。

管理员可在「用户管理」分配邮箱、设置配额和发件权限，在「所有邮箱」搜索地址、修改备注或开启独立登录。独立邮箱账号只能访问自己的收件箱。

## 用脚本等验证码

在 Worker 设置独立的 `ROOT_ADMIN_TOKEN`。在可信的脚本环境中，将 `VEIL_URL` 设为站点根地址，例如 `https://mail.example.com`，将 `VEIL_API_KEY` 设为同一把管理密钥。客户端会自动添加 `Authorization: Bearer` 请求头，无需登录或保存 Cookie。

> **管理密钥可读写全站数据。** 不要放进网页、公开仓库或第三方回调。只需开放部分接口时，按 [API 权限说明](docs/api.md) 单独配置受限密钥。

在项目根目录新建 `demo.mjs`，用 Node.js 22 运行 `node demo.mjs`，无需安装 npm 包：

```js
import { createVeil } from './client/veil.mjs';

const mail = createVeil();
const { address } = await mail.create({ expiry: '1h' });
console.log('请向这个地址发送验证码：', address);

const { code, messageId } = await mail.waitForCode(address, { timeoutMs: 120_000 });
console.log('验证码：', code);
```

复用同一地址时，把上一次的 `messageId` 作为 `after`，就不会再次取到那封邮件里的验证码：

```js
const next = await mail.waitForCode(address, { after: messageId });
```

| 要做的事 | 客户端调用 |
| --- | --- |
| 立即查询一次，无匹配时 `code` 为 `null` | `mail.code(address)` |
| 批量取码，按输入顺序返回 | `mail.codes(addresses)` |
| 批量创建，检查 `created` 和 `failed` | `mail.createMany(10, { expiry: '24h' })` |
| 读取列表、正文和原始邮件 | `mail.inbox(address)`、`mail.message(id)`、`mail.download(id)` |

批量取码每次最多 50 个地址。每个地址只查最近 20 封邮件，验证码按字符串返回，保留前导零。网页和 Node.js 客户端默认创建 24 小时邮箱；直接调用 HTTP 创建接口时，省略 `expiry` 表示永久。

## 自托管到 Cloudflare

> [!IMPORTANT]
> **此版本用于全新部署，需要空的 D1 数据库。** 现有实例请先保留原有 Worker、数据库和 R2 桶。不要把旧库直接绑定到新版 Worker。

1. 准备一个已接入 Cloudflare 的收件域名。按 [部署指南](docs/deployment-runbook.md) 创建或绑定 D1、R2、Workers 静态资源和用于限流的 Durable Object。
2. 设置 `MAIL_DOMAIN`、`ADMIN_PASSWORD` 和 `JWT_TOKEN`。多个收件域名用逗号分隔。管理 API 另设 `ROOT_ADMIN_TOKEN`；需要发件时再配置 [Resend](docs/resend.md)。
3. 通过 [GitHub Actions](.github/workflows/deploy.yml) 或本机 Wrangler 部署。工作流可手动运行，也会在向 `main` 推送应用源码或部署配置变更时触发。
4. 在 **Email Routing** 中将收件域名的 Catch-all 指向该 Worker。访问 `/api/health` 确认 `ok: true`，再登录网页，创建一个地址并从外部邮箱向它发信。

**先建地址，再投递。** Veil 只把收到的邮件存入已创建且未过期的邮箱。健康检查通过但收不到邮件时，先核对地址有效期、`MAIL_DOMAIN` 和 Catch-all 的目标 Worker。

## 开发与验证

[Worker 入口](src/worker.js) 加载 [Rust/Wasm 邮件内核](rust/email-mime/)，由 JavaScript 处理路由、鉴权和存储。D1 保存邮箱、邮件摘要和验证码，R2 保存 EML 原件。收件时只解析所需部分，查看内联图片时再读取对应内容。[网页](public/) 使用原生 ES Modules，无需打包。

本地构建需要支持 Edition 2024 的 Rust stable 和 Node.js 22.23 或更新版本。在项目根目录执行：

```bash
rustup target add wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown --target-dir rust/email-mime/target --manifest-path rust/email-mime/Cargo.toml
node --test tests/email-mime-wasm.test.mjs tests/mail-api.test.mjs
```

数据库定义维护在 [databaseSchema.js](src/databaseSchema.js)。修改后同步生成 [d1-init.sql](d1-init.sql)：

```bash
node --input-type=module -e "import {writeFileSync} from 'node:fs'; import {initializationSql} from './src/databaseSchema.js'; writeFileSync('d1-init.sql',initializationSql())"
```

[Apache License 2.0](LICENSE)
