# Veil API：一把密钥读写邮箱

在 Worker 的 Secrets 设置独立的 `ROOT_ADMIN_TOKEN`。在可信脚本中使用同一个值发送 `Authorization: Bearer <密钥>`，也可选 `X-API-Key` 或 `X-Admin-Token`。每次只用一种。无需登录、Cookie、第二把公共密钥或接收令牌。

管理密钥具有管理员权限，可以操作全站邮箱、邮件、用户、配额、登录权限、发件和邮件注入。不要在网页、公开客户端、URL、日志或第三方回调中使用这把密钥。它不代替网页密码、会话签名密钥或部署方的发件凭据。

## PowerShell：生成邮箱，读取最新验证码

将 `VEIL_URL` 设为网站根地址，把管理密钥通过本机的秘密管理方式放入 `VEIL_API_KEY`。

```powershell
$base = $env:VEIL_URL.TrimEnd('/')
$headers = @{ Authorization = "Bearer $env:VEIL_API_KEY" }

# access 应为 admin。
Invoke-RestMethod "$base/api/public/api-key/info" -Headers $headers

$box = Invoke-RestMethod "$base/api/generate" -Headers $headers -Method Post -ContentType 'application/json' -Body '{"expiry":"24h"}'
$box.address
$address = [uri]::EscapeDataString($box.address)

# 向该邮箱发信后读取验证码；未收到时 code 为 null。
$first = Invoke-RestMethod "$base/api/public/code?mailbox=$address" -Headers $headers
$first.code

# 需要正文时再查详情。
$inbox = Invoke-RestMethod "$base/api/emails?mailbox=$address" -Headers $headers
if ($inbox.Count) { Invoke-RestMethod "$base/api/email/$($inbox[0].id)" -Headers $headers }
```

## Node.js 22：一批邮箱一次取码

[客户端](../client/veil.mjs) 默认读取相同的环境变量，也可用 `createVeil({url, key})`。只允许 HTTPS 或本机 HTTP。

```js
import { createVeil } from './client/veil.mjs';
const mail = createVeil();
const { created, failed } = await mail.createMany(5, { expiry: '1h' });
const addresses = created.map(item => item.address);
const results = await mail.codes(addresses);
const users = await mail.request('/api/users', { query: { limit: 20 } });
```

| 需求 | 方法 |
| --- | --- |
| 身份、域名 | `mail.info()`、`mail.domains()` |
| 随机或自定义地址 | `mail.create()`、`mail.create({prefix: 'hello'})` |
| 筛选邮箱 | `mail.mailboxes({domain, creator, q, limit, offset})` |
| 单次或批量取码 | `mail.code(address)`、`mail.codes(addresses)` |
| 只等更新的验证码 | `mail.waitForCode(address, { after: lastMessageId, timeoutMs: 60000, signal })` |
| 列表、详情、原件 | `mail.inbox(address, { after, limit })`、`mail.message(id)`、`mail.download(id)`（返回 Response） |
| 发信 | `mail.send({ from, to, subject, text })`、`mail.sendBatch(items)` |
| 永久删除 | `mail.deleteMessage(id)`、`mail.deleteMailbox(address)` |
| 其余接口 | `mail.request(path, { method, query, body, signal })` |

客户端等待验证码先查一次，间隔从 1 秒逐步增加到 5 秒，遵守 429 的 Retry-After，默认 60 秒后中止。写入失败不会自动重试；超时先核对状态。HTTP 错误可读取 `error.status`、`error.retryAfter` 与 `error.data`。部分接口返回纯文本错误。

## 取码、创建和注入

- `GET /api/public/api-key/info`：确认密钥，返回 `access: "admin" | "public"` 与能力列表。
- `GET /api/public/domains` 或 `GET /api/domains`：`{"domains":["example.com"]}`。
- `GET /api/public/code?mailbox=box%40example.com&after=123`：单地址取码。可省略 after。
- `POST /api/public/extract-codes`：`{"addresses":["a@example.com","b@example.com"],"after":123}`，最多 50 个地址，返回数组。剔除空输入后保留顺序及重复项。
- 每个地址仅在最新 **20** 封中取第一个非空验证码，同秒邮件按 ID 倒序。可选 after 是严格大于的邮件 ID 下界。不会返回第 21 封中的旧码。

```json
{"address":"box@example.com","code":"482193","messageId":124,"receivedAt":"2026-12-28 08:03:19"}
```

邮箱不存在或没有新码时后三个字段均为 null。将代码视为字符串，保留前导零、字母与连字符。复用邮箱时，在触发下一次发码前记下最新邮件 ID，传给 after。

| 方法与路径 | JSON 请求体 | 返回要点 |
| --- | --- | --- |
| POST /api/generate | `{"length":12,"prefix_mode":"random","expiry":"24h"}` | address、quota |
| POST /api/create | `{"prefix":"name","domain":"example.com","expiry":"1h"}` | address、quota。占用 409，配额不足 429 |
| POST /api/generate-bulk | `{"count":10,"prefix_mode":"name","random_domain":true,"expiry":"3d"}` | total、created、failed、successCount、failedCount、quota；须检查部分失败 |
| POST /api/public/batch-create-emails | `{"count":5,"expiryDays":7}` | emails 数组含 address、createdAt、expiresAt；整批创建，1–20 个、1–30 天 |
| POST /receive | `{"to":"box@example.com","from":"notify@example.net","subject":"验证码 482193","text":"…"}` | success；可另传 html。受信注入，非普通发信 |

前三个创建接口的 quota 为写入后该用户的 `{used,limit}`。普通用户批量上限 50，管理员 100，配额在事务内约束。随机或人名模式 length 为 4–32；自定义前缀仅单个，1–64 位，字符限 a-z、0-9、点、下划线、连字符，不允许连续点或首尾点。domain 必须是配置域名，可用零起始 domainIndex。expiry 可用 1h、24h、3d、permanent；原始 HTTP 省略 expiry 为永久，网页与 Node 客户端默认 24h。

公开批量接口的可选 prefix 在多地址时最多 58 位，会追加 6 位随机后缀。使用管理密钥生成的地址绑定到配置的管理员，发件和置顶仍按绑定关系执行。使用受限公共密钥创建的地址没有管理员绑定。

## 邮件

- `GET /api/emails?mailbox=…&limit=20&after=0`：数组项含 id、sender、subject、received_at、is_read、preview、verification_code。默认 20，最多 50；after 可选，只列出更大 ID。邮箱本人可省略 mailbox。轮询同一列表时把上次 ETag 作为 If-None-Match，列表与已读状态未变返回 304，无正文。切换身份、邮箱或筛选后丢弃旧 ETag。
- `GET /api/emails/batch?ids=1,2,3`：最多 50 封元数据，按权限过滤。
- `GET /api/email/:id`：正文 content、清洗后的 html_content、验证码及原件下载路径 download。打开后标为已读。R2 不可用时仅显示摘要。
- `GET /api/email/:id/download`：原始 message/rfc822 流；`GET /api/email/:id/inline/:cid`：按内容 ID 读取内联资源。
- `DELETE /api/email/:id`：永久删除单封邮件。会返回 deleted。
- `DELETE /api/emails?mailbox=…`：永久清空该邮箱全部邮件，返回 deletedCount。原件引用经事务触发器排队，由 Cron 删除。

## 邮箱管理

`GET /api/mailboxes` 支持 limit（默认 10，最多 100）、offset、q（地址模糊搜索）、domain、can_login（true/false）、created_by（创建者 ID）、creator（用户名部分匹配）。管理员返回 `{mailboxes,pagination}`。普通用户或管理员加 `scope=own` 返回自己的邮箱数组。每项含 email_count 和 expires_at（UTC，永久邮箱为 null）。邮箱数字 ID 与邮件 ID 不可混用。

| 操作 | 参数 |
| --- | --- |
| GET /api/user/quota | used、limit、isAdmin；严格管理员这里看到全站邮箱数 |
| POST /api/mailboxes/pin?address=… | 切换自己绑定邮箱的置顶状态，无需正文 |
| POST /api/mailboxes/remark | `{address,remark}`，最多 200 字 |
| POST /api/mailboxes/toggle-login | `{address,can_login}`，布尔值或 0/1 |
| POST /api/mailboxes/batch-toggle-login | `{addresses,can_login}`，最多 100 个地址 |
| GET /api/mailboxes/password?address=… | is_default、recoverable、password；不可恢复为 null，切勿记录响应 |
| POST /api/mailboxes/change-password | `{address,new_password}`，6–128 位 |
| POST /api/mailboxes/reset-password?address=… | 恢复为地址本身，无需正文 |
| DELETE /api/mailboxes?address=… | 管理员永久删除邮箱、全部绑定与邮件；普通用户解除绑定，最后一个用户解除时删除邮箱与邮件 |
| POST /api/mailboxes/batch-delete | `{"ids":[1,2,3]}`，管理员永久删除 1–100 个不同数字 ID 对应的邮箱、邮件和全部绑定 |

批量操作检查 success_count、fail_count 与 results 中每一项。不存在的 ID 单独标记失败。

## 用户、权限与登录

| 操作 | 参数 |
| --- | --- |
| GET /api/users | limit（1–100）、offset、sort=asc 或 desc；加 page 返回分页对象，scope=options 仅返回 ID 和用户名 |
| POST /api/users | `{"username":"alice","name":"Alice","mailboxLimit":10,"can_send":false}`，可加 password；无密码不能正常登录 |
| PATCH /api/users/:userId | 按需传 username、name、password、mailboxLimit、can_send、status（Active 或 Inactive） |
| DELETE /api/users/:userId | 永久删除用户、专属邮箱及邮件，保留共享邮箱 |
| GET /api/users/:userId/mailboxes | 读取绑定列表，普通用户只可读本人 |
| POST /api/users/assign 或 /api/users/unassign | `{"username":"alice","address":"a@example.com"}`；解除关联不删除邮箱 |
| POST /api/login | 浏览器登录：`{"username":"alice","password":"…"}`；用户名最多 254 位，密码最多 1024 位，保留密码首尾空格 |
| GET /api/session | 身份、strictAdmin、发件授权及配额；管理密钥也可直接查询 |
| POST /api/logout | 清除浏览器会话 Cookie |
| PUT /api/mailbox/password | 仅邮箱本人会话：`{"currentPassword":"…","newPassword":"…"}` |

创建或修改用户时，mailboxLimit 范围 0–999999；非空自定义密码为 6–128 位。布尔值用 true/false 或 1/0。启用 Turnstile 后，登录还须传 JSON 字段 `cf-turnstile-response` 或请求头 `CF-Turnstile-Response`。

网页使用 `iding-session` Cookie，有效期 24 小时，在剩余不超过 6 小时且校验成功时续期。用户停用、改名、删除，以及邮箱被禁止登录、过期或删除后，旧身份不能再访问。邮箱本人仅能查看自己最近 24 小时的邮件。管理密钥调用不依赖会话，也不会换发 Cookie。

## 发信

部署方配置 `RESEND_API_KEY`，调用方仍只需要 Veil 的管理密钥，或有发件权限的用户会话。发件地址必须已绑定到当前用户。普通公共密钥不能发件。

```json
{"from":"owned@example.com","fromName":"Veil","to":"recipient@example.net","subject":"Hello","text":"Hello"}
```

- `POST /api/send`：上述对象，可传 html。成功返回 success 和 Resend id。
- `POST /api/send/batch`：同样的对象组成 1–100 项数组。按域名选择服务器密钥，回执按输入顺序返回。部分组未获回执时返回 207 和 success:false，全部未获回执为 502。核对 result 中每项的 id 或 error 后再决定是否重试，避免重复发送。
- `GET /api/sent?from=…` 列出发件记录；`GET /api/sent/:id`、`DELETE /api/sent/:id` 用本地数字 ID 查询或删除记录。删除本地记录不会撤回邮件。
- `GET /api/send/:id`、`PATCH /api/send/:id`、`POST /api/send/:id/cancel` 使用 Resend ID。更新计划发送时间传 `scheduledAt`，取消无需请求体。

## 其他配置

- `PUBLIC_API_KEY` 可选，仅限上述 `/api/public/*`，用 Bearer 或 X-API-Key。知道邮箱地址即可读取该地址的验证码，因此也须保密。不能用此密钥读取正文、注入或管理用户。
- `RECEIVE_TOKEN` 可选，只用于独立的 `POST /receive` 回调，通过 Bearer 或 X-Receive-Token 提交。管理密钥也可直接注入。公网未配置二者时拒绝注入；仅 localhost 且均未配置时允许无令牌调试。
- Email Routing 只投递到已有且未到期的邮箱。R2 归档失败仍会保存摘要与验证码。受信注入接口会为不存在的地址创建未绑定、无到期时间的邮箱，R2 归档失败返回 500。需要有效期时先调创建接口。
- 默认不开放跨域。跨站 Cookie 使用 `CORS_ORIGINS` 指定精确 Origin 列表（逗号分隔），配置 `CORS_ALLOW_CREDENTIALS=true`；不要用通配 Origin。
- `GET /api/health` 无需登录，返回服务与配置状态。限流返回 429 和 Retry-After；客户端应在指定时间之后再试。
