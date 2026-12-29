import { actions } from './page-actions.js';
import { domainAPI } from './api-auth-domain.js';
import { emailAPI, mailboxAPI } from './api-mailbox.js';
import { logout, requireAdmin } from './auth.js';
import {
    animateDelete, closeModal, copyText, escapeHtml, formatDate, formatTime, getStorage,
    initCommon, openIOSAlert, openModal, removeStorage, setStorage, showToast, reportPageError
} from './common.js';
import { toggleTheme } from './theme.js';
import { initThemeSwitch } from './admin-theme.js';
import { createComposeController } from './compose.js';
import { createDomainSelector } from './domain-selector.js';
import { createInboxController } from './inbox.js';
import { createAdminHomeController } from './admin-home.js';
import { createAdminState } from './admin-state.js';
import { applyUserManagementAccessUI, initEmailPageSizeSelect, updateUserInfo } from './admin-utils.js';
import { initAdminEventListeners } from './admin-events.js';
import { mountHomeTemplate } from './home-template.js';
import { mountSharedOverlays } from './shared-overlays.js';

const state = createAdminState();
const deps = {
    mailboxAPI, emailAPI, showToast, copyText, openModal, closeModal, openIOSAlert,
    animateDelete, escapeHtml, formatTime, formatDate, getStorage, setStorage, removeStorage,
};
const pages = new Map();
let domainSelector;
let home;
let inbox;
let view = 'home';

async function mountPage(name) {
    if (name === 'users') {
        const [{ createAdminUsersController }, { userAPI }] = await Promise.all([
            import('./admin-users.js'), import('./api-user.js')
        ]);
        return createAdminUsersController({ state, deps: { ...deps, userAPI }, domainSelector });
    }
    const [{ createAdminMailboxController }, { adminMailboxAPI }, { userAPI }] = await Promise.all([
        import('./admin-mailboxes.js'), import('./api-admin-mailbox.js'), import('./api-user.js')
    ]);
    return createAdminMailboxController({ state, deps: { ...deps, adminMailboxAPI, userAPI }, domainSelector, inbox, home });
}

async function switchView(name) {
    if (view === name && !document.getElementById('view-' + name).inert) return;
    view = name;
    document.querySelectorAll('.nav-item, .tab-item').forEach(el => {
        const selected = el.dataset.view === name;
        el.classList.toggle('active', selected);
        if (selected) el.setAttribute('aria-current', 'page');
        else el.removeAttribute('aria-current');
    });
    document.querySelectorAll('.view-section').forEach(el => el.classList.toggle('active', el.id === 'view-' + name));
    document.querySelector('.main-content').scrollTo(0, 0);
    if (name === 'home') {
        if (state.currentEmail) inbox.startInboxPoll();
        return;
    }
    inbox.stopInboxPoll();
    const panel = document.getElementById('view-' + name);
    panel.inert = true;
    try {
        if (!pages.has(name)) pages.set(name, mountPage(name));
        const page = await pages.get(name);
        panel.inert = false;
        if (name !== view) return;
        if (name === 'users') await page.loadUsers();
        else await Promise.all([page.loadAllMailboxes(), page.loadUserFilter()]);
    } catch (error) {
        pages.delete(name);
        showToast('加载失败，请重新选择页面');
        console.error(error);
    }
}

async function init() {
    state.currentUser = await requireAdmin();
    if (!state.currentUser) return;
    updateUserInfo(state);
    mountHomeTemplate(document.querySelector('#view-home .content-body'), 'StrictAdmin');
    mountSharedOverlays();
    domainSelector = createDomainSelector({ domainAPI, role: 'StrictAdmin' });
    inbox = createInboxController({
        emailAPI, getActiveEmail: () => state.currentEmail,
        onEmails: (_, address, count) => home.updateEmailCount(address, count)
    });
    createComposeController({ sendAPI: emailAPI, getFromAddress: () => state.currentEmail });
    home = createAdminHomeController({ state, deps, domainSelector, inbox });
    actions.toggleSendSwitch = element => element.setAttribute('aria-checked', String(element.classList.toggle('on')));
    document.getElementById('userModal').addEventListener('modal:closed', () => {
        document.getElementById('inputPassword').value = '';
    });
    Object.assign(actions, { switchView, toggleTheme, logout });
    initCommon();
    applyUserManagementAccessUI(state);
    initAdminEventListeners({ logout, inbox });
    initThemeSwitch();
    initEmailPageSizeSelect(state);
    await Promise.all([domainSelector.loadDomains(state.currentUser.domains), home.loadHistory()]);
}

init().catch(reportPageError);
