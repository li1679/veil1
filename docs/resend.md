# 在 Veil 发信

Veil 管理密钥用于调用自己的 Worker。部署方只需要在 Worker 中配置一次 Resend 发件凭据，脚本无需接触它。

1. 在 Resend 验证发件域名，并创建具有相应发送或管理权限的密钥。发件地址必须属于已验证域名。
2. 在 Worker 的 Secrets 中设置 `RESEND_API_KEY`，并确保 `MAIL_DOMAIN` 含要使用的域名。支持三种格式：
   - 一个密钥：直接输入单一值。
   - 多个域名：`example.com=KEY_A,mail.example.net=KEY_B`。
   - JSON 映射：`{"example.com":"KEY_A","mail.example.net":"KEY_B"}`。
3. 在网页选择当前用户已绑定的地址，点击「发送」。普通用户需有发件权限。独立邮箱登录只收件。
4. 脚本可用 `mail.send({from, to, subject, text})`。若需要 HTML 与纯文本两种格式，分别传 html、text。

`POST /api/send/batch` 先验证全部发件地址的归属，再按服务密钥分组。每组读取 [Resend 批量回执](https://resend.com/docs/api-reference/emails/send-batch-emails)，按原输入顺序返回。HTTP 207 代表部分组未获得回执，应逐项核对，不能整批盲目重发。供应商接受请求不等于对方已收到邮件。

本地记录用 `GET /api/sent?from=…` 和 `GET /api/sent/:id` 查询。需要向 Resend 查询、改期或取消，用 `/api/send/:id` 对应接口以及供应商 ID，见 [API 文档](api.md)。
