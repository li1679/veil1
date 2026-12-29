export function fillUserModal(values) {
    document.getElementById('modalTitle').textContent = values.id ? '编辑用户' : '新增用户';
    document.getElementById('editUserId').value = values.id;
    document.getElementById('inputName').value = values.name;
    document.getElementById('inputLoginUsername').value = values.username;
    const password = document.getElementById('inputPassword');
    password.value = '';
    document.getElementById('inputQuota').value = values.quota;
    const sendSwitch = document.getElementById('inputSendSwitch');
    sendSwitch.classList.toggle('on', Boolean(values.canSend));
    sendSwitch.setAttribute('aria-checked', String(Boolean(values.canSend)));
    document.getElementById('inputInitialEmail').value = '';
    document.getElementById('initialEmailRow').hidden = Boolean(values.id);
}

export function readUserFormData() {
    const id = document.getElementById('editUserId').value;
    const prefix = document.getElementById('inputInitialEmail').value.trim();
    return {
        id,
        name: document.getElementById('inputName').value.trim(),
        username: document.getElementById('inputLoginUsername').value.trim(),
        password: document.getElementById('inputPassword').value,
        quota: document.getElementById('inputQuota').valueAsNumber,
        can_send: document.getElementById('inputSendSwitch').classList.contains('on'),
        initial_mailbox: !id && prefix ? { prefix, domain: document.getElementById('inputInitialDomain').value } : null
    };
}

export function validateUserForm(data) {
    if (!data.username) return '请填写用户名';
    if (!data.id && !data.password) return '请填写密码';
    if (!Number.isInteger(data.quota) || data.quota < 0 || data.quota > 999999) return '配额必须为 0–999999 的整数';
    if (data.password && (data.password.length < 6 || data.password.length > 128)) return '密码长度须为 6–128 位';
    if (data.initial_mailbox && !data.quota) return '分配初始邮箱至少需要 1 个配额';
    if (data.initial_mailbox && !data.initial_mailbox.domain) return '请选择邮箱域名';
    return '';
}
