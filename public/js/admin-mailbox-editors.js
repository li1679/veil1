import { actions } from './page-actions.js';
import { runExclusive } from './async-actions.js';

export function registerMailboxEditors(args) {
    const ctx = { ...args, currentPwdEditId: null, currentRemarkEditId: null };
    document.getElementById('passwordModal').addEventListener('modal:closed', () => {
        ctx.currentPwdEditId = null;
        resetPasswordModalFields();
    });
    actions.openPwdModal = (id, address) => openPwdModal(ctx, id, address);
    actions.closePwdModal = () => closePwdModal(ctx);
    actions.copyOldPassword = (event) => copyOldPassword(ctx, event);
    actions.savePassword = () => {
        const password = document.getElementById('newPasswordInput').value;
        const address = document.getElementById('pwdEditEmail').textContent;
        if (!password || password === address) {
            return ctx.deps.openIOSAlert('恢复默认密码？', '原密码将失效，邮箱地址本身将成为登录密码。', () => savePassword(ctx), '恢复默认');
        }
        if (password.length < 6 || password.length > 128) return ctx.deps.showToast('密码长度须为 6–128 位');
        ctx.deps.openIOSAlert('更新登录密码？', '原密码将失效，后续登录须使用新密码。', () => savePassword(ctx), '更新密码');
    };
    actions.openRemarkModal = (id, address) => openRemarkModal(ctx, id, address);
    actions.closeRemarkModal = () => closeRemarkModal(ctx);
    actions.saveRemark = () => runExclusive('save-remark', () => saveRemark(ctx));
}

async function openPwdModal(ctx, id, address) {
    ctx.currentPwdEditId = id;
    document.getElementById('pwdEditEmail').textContent = address;
    resetPasswordModalFields();
    ctx.deps.openModal('passwordModal');
    try {
        const res = await ctx.deps.adminMailboxAPI.getPassword(address);
        if (ctx.currentPwdEditId === id) fillOldPasswordHint(res);
    } catch (error) {
        if (ctx.currentPwdEditId === id) document.getElementById('oldPasswordHint').textContent = error?.message || '获取原密码失败';
    }
}

function closePwdModal(ctx) {
    ctx.deps.closeModal('passwordModal');
    ctx.currentPwdEditId = null;
}

function copyOldPassword(ctx, event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    const value = document.getElementById('oldPasswordInput')?.value || '';
    if (!value) return ctx.deps.showToast('暂无可复制的原密码');
    ctx.deps.copyText(value);
}

async function savePassword(ctx) {
    if (!ctx.currentPwdEditId) return;
    const password = document.getElementById('newPasswordInput').value;
    const mailbox = ctx.state.allMailboxes.find((item) => item.id === ctx.currentPwdEditId);
    try {
        await ctx.deps.adminMailboxAPI.update(ctx.currentPwdEditId, {
            password: password || null,
            password_changed: Boolean(password && password !== mailbox?.address),
        });
        ctx.deps.showToast(!password || password === mailbox?.address ? '已恢复默认密码' : '密码已修改');
        if (mailbox) mailbox.password_changed = Boolean(password && password !== mailbox.address);
        ctx.renderAllMailboxes();
        closePwdModal(ctx);
    } catch (error) {
        ctx.deps.showToast(error.message || '保存失败');
    }
}

function openRemarkModal(ctx, id, address) {
    ctx.currentRemarkEditId = id;
    document.getElementById('remarkEditEmail').textContent = address;
    const mailbox = ctx.state.allMailboxes.find((item) => item.id === id);
    document.getElementById('remarkInput').value = mailbox?.remark || '';
    ctx.deps.openModal('remarkModal');
}

function closeRemarkModal(ctx) {
    ctx.deps.closeModal('remarkModal');
    ctx.currentRemarkEditId = null;
}

async function saveRemark(ctx) {
    if (!ctx.currentRemarkEditId) return;
    const remark = (document.getElementById('remarkInput')?.value || '').trim();
    const mailbox = ctx.state.allMailboxes.find((item) => item.id === ctx.currentRemarkEditId);
    try {
        const res = await ctx.deps.adminMailboxAPI.update(ctx.currentRemarkEditId, { remark });
        if (mailbox) mailbox.remark = (res && typeof res.remark === 'string') ? res.remark : remark;
        ctx.renderAllMailboxes();
        ctx.deps.showToast('备注已保存');
        closeRemarkModal(ctx);
    } catch (error) {
        ctx.deps.showToast(error.message || '保存失败');
    }
}

function resetPasswordModalFields() {
    document.getElementById('oldPasswordInput').value = '';
    document.getElementById('oldPasswordHint').innerHTML = '<i class="ph ph-info"></i> 正在获取原密码...';
    document.getElementById('newPasswordInput').value = '';
    document.getElementById('newPasswordInput').placeholder = '';
}

function fillOldPasswordHint(res) {
    document.getElementById('oldPasswordInput').value = res?.password ?? '';
    const hint = document.getElementById('oldPasswordHint');
    if (!res?.recoverable && !res?.is_default) {
        hint.innerHTML = '<i class="ph ph-info"></i> 该邮箱密码已自定义，但旧密码未保存，无法显示。可直接设置新密码。';
    } else if (res?.is_default) {
        hint.innerHTML = '<i class="ph ph-info"></i> 当前为默认密码（同邮箱地址）。';
    } else {
        hint.textContent = '';
    }
}
