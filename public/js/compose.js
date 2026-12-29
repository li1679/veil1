import { actions } from './page-actions.js';
import { showToast, openModal, closeModal, openIOSAlert } from './common.js';

const fields = ['senderNameInput', 'toInput', 'subjectInput', 'contentInput'];

export function setSendPermission(button, allowed) {
    button.classList.toggle('is-allowed', allowed);
    button.classList.toggle('is-hidden', !allowed);
}

function closeSendModal() {
    if (!fields.some(id => document.getElementById(id).value.trim())) return closeModal('sendModalOverlay');
    openIOSAlert('放弃这封邮件？', '已填写的内容不会保留。', () => closeModal('sendModalOverlay'), '放弃');
}

function bindDismiss() {
    document.getElementById('sendModalOverlay').addEventListener('modal:dismiss', event => {
        event.preventDefault();
        closeSendModal();
    });
}

export function createComposeController({ sendAPI, getFromAddress, canSend }) {
    let sending = false;

    function openSendModal() {
        if (!getFromAddress()) return showToast('请先生成邮箱');
        if (canSend && !canSend()) return showToast('您没有发送邮件的权限');
        for (const id of fields) {
            document.getElementById(id).value = '';
        }
        checkComposeInput();
        openModal('sendModalOverlay');
    }

    function confirmSendEmail() {
        const { to } = readComposeValues();
        openIOSAlert('发送邮件？', '邮件将发往 ' + to + '，发送后无法撤回。', doSendEmail, '发送', { destructive: false });
    }

    function checkComposeInput() {
        const { to, subject } = readComposeValues();
        const button = document.getElementById('sendBtn');
        button.disabled = sending || !to || !subject;
        button.classList.toggle('active', !button.disabled);
    }

    async function doSendEmail() {
        if (sending) return;
        if (canSend && !canSend()) return showToast('您没有发送邮件的权限');
        const values = readComposeValues();
        if (!values.to || !values.subject) return showToast('请填写收件人和主题');
        sending = true;
        checkComposeInput();
        const send = document.getElementById('sendBtn');
        send.innerHTML = '<i class="ph ph-spinner spinning"></i>发送中';
        try {
            await sendAPI.send(getFromAddress(), values.fromName, values.to, values.subject, values.content);
            closeModal('sendModalOverlay');
            showToast('邮件已发送');
        } catch (error) {
            showToast(error.message || '发送失败');
        } finally {
            sending = false;
            send.textContent = '发送';
            checkComposeInput();
        }
    }

    bindDismiss();
    const handlers = { openSendModal, closeSendModal, checkComposeInput, confirmSendEmail, doSendEmail };
    Object.assign(actions, handlers);
    return handlers;
}

function readComposeValues() {
    return {
        fromName: document.getElementById('senderNameInput').value.trim() || 'Veil',
        to: document.getElementById('toInput').value.trim(),
        subject: document.getElementById('subjectInput').value.trim(),
        content: document.getElementById('contentInput').value,
    };
}
