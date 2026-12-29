import { domainAPI, quotaAPI } from './api-auth-domain.js';
import { emailAPI, mailboxAPI } from './api-mailbox.js';
import { canSend, logout, requireUser } from './auth.js';
import {
    animateDelete, copyText, formatTime, getStorage, initCommon,
    openIOSAlert, removeStorage, setStorage, showToast, reportPageError
} from './common.js';
import { createComposeController, setSendPermission } from './compose.js';
import { createDomainSelector } from './domain-selector.js';
import { createInboxController } from './inbox.js';
import { createUserHomeController } from './user-home.js';
import { createUserPageState } from './user-state.js';
import { mountHomeTemplate } from './home-template.js';
import { mountSharedOverlays } from './shared-overlays.js';
import { initUserEventListeners } from './user-events.js';

const state = createUserPageState();
let home;
let quotaRevision = 0;

function updateUserInfo() {
    quotaRevision++;
    const { quotaUsed, quota, name, username } = state.currentUser;
    document.getElementById('userAvatar').textContent = (name || username || 'U').substring(0, 2).toUpperCase();
    document.getElementById('userName').textContent = name || username;
    document.getElementById('quotaDisplay').textContent = `已生成 ${quotaUsed ?? 0}/${quota ?? 10} 个邮箱`;
    setSendPermission(document.getElementById('sendActionBtn'), canSend(state.currentUser));
    home.syncGenerateButton();
}

async function refreshQuota() {
    const current = ++quotaRevision;
    try {
        const quota = await quotaAPI.get();
        if (current !== quotaRevision) return;
        state.currentUser.quotaUsed = quota.used;
        state.currentUser.quota = quota.limit;
        updateUserInfo();
    } catch (error) { showToast(error.message || '配额刷新失败，请重试'); }
}

async function init() {
    state.currentUser = await requireUser();
    if (!state.currentUser) return;
    mountHomeTemplate(document.querySelector('.user-content'), 'User');
    mountSharedOverlays();
    initCommon();
    const domainSelector = createDomainSelector({ domainAPI });
    const inbox = createInboxController({
        emailAPI, getActiveEmail: () => state.currentEmail,
        onEmails: (_, address, count) => home.updateEmailCount(address, count)
    });
    createComposeController({
        sendAPI: emailAPI, getFromAddress: () => state.currentEmail, canSend: () => canSend(state.currentUser)
    });
    home = createUserHomeController({
        state, domainSelector, inbox, refreshQuota,
        deps: { mailboxAPI, emailAPI, showToast, copyText, openIOSAlert, animateDelete,
            formatTime, getStorage, setStorage, removeStorage, updateUserInfo }
    });
    initUserEventListeners({ logout, inbox });
    updateUserInfo();
    await Promise.all([domainSelector.loadDomains(state.currentUser.domains), home.loadHistory()]);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshQuota(); });
}

init().catch(reportPageError);
