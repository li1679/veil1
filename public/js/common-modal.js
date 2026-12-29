import { showToast } from './common-toast.js';

const modalStack = [];
const modalLastFocus = new Map();
let modalA11yInitialized = false;
let pendingAlertAction = null;
let confirming = false;

function getFocusableElements(root) {
    if (!root) return [];
    const selector = [
        'a[href]', 'button:not([disabled])', 'textarea:not([disabled])',
        'input:not([disabled])', 'select:not([disabled])',
        '[tabindex]:not([tabindex="-1"])'
    ].join(',');
    return Array.from(root.querySelectorAll(selector)).filter(isFocusableElement);
}

function isFocusableElement(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return el.offsetParent !== null;
}

function getTopModal() {
    const topId = modalStack[modalStack.length - 1];
    if (!topId) return null;
    const modal = document.getElementById(topId);
    return modal && modal.classList.contains('active') ? modal : null;
}

function focusFirstElement(modal) {
    if (!(modal instanceof HTMLElement)) return;
    const focusables = getFocusableElements(modal);
    if (focusables.length > 0) {
        focusables[0].focus();
        return;
    }
    modal.setAttribute('tabindex', '-1');
    modal.focus();
}

// A message row can be replaced when its read state changes underneath a sheet.
function rememberFocus(modalId) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const row = active.closest('[data-row-key]');
    const parent = row?.parentElement;
    const action = active.closest('[data-action]')?.dataset.action;
    modalLastFocus.set(modalId, () => {
        if (active.isConnected) return active;
        if (!parent?.isConnected || !action) return null;
        const item = Array.from(parent.children).find(el => el.dataset.rowKey === row.dataset.rowKey);
        return item?.querySelector('[data-action="' + CSS.escape(action) + '"]');
    });
}

function handleModalKeydown(event) {
    const modal = getTopModal();
    if (!modal) return;
    if (event.key === 'Escape') return handleModalEscape(event, modal);
    if (event.key === 'Tab') trapModalFocus(event, modal);
}

function handleModalEscape(event, modal) {
    const modalId = modal.id || '';
    if (!modalId) return;
    event.preventDefault();
    if (modalId === 'iosAlertModal') {
        if (!confirming) closeIOSAlert();
        return;
    }
    requestDismiss(modal);
}

function requestDismiss(modal) {
    const event = new Event('modal:dismiss', { cancelable: true });
    if (modal.dispatchEvent(event)) closeModal(modal.id);
}

function trapModalFocus(event, modal) {
    const focusables = getFocusableElements(modal);
    if (focusables.length === 0) {
        event.preventDefault();
        modal.focus();
        return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!(active instanceof Element) || !modal.contains(active)) {
        event.preventDefault();
        first.focus();
    } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
    } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
    }
}

function handleModalOverlayClick(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.classList.contains('modal-overlay')) return;
    if (!target.classList.contains('active')) return;
    if (event.target !== target || target.id === 'iosAlertModal') return;
    requestDismiss(target);
}

function setPageInert(inert) {
    for (const page of document.querySelectorAll('#app-view, .mobile-tab-bar, .user-layout, .mailbox-layout')) {
        page.inert = inert;
    }
}

function ensureModalA11y() {
    if (modalA11yInitialized || typeof document === 'undefined') return;
    modalA11yInitialized = true;
    document.addEventListener('keydown', handleModalKeydown);
    document.addEventListener('click', handleModalOverlayClick);
}

export function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    ensureModalA11y();
    const previous = getTopModal();
    if (previous === modal) return;
    rememberFocus(modalId);
    if (previous) {
        previous.inert = true;
    } else setPageInert(true);
    modalStack.push(modalId);
    modal.style.zIndex = String(2000 + modalStack.length);
    modal.setAttribute('aria-hidden', 'false');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.classList.add('active');
    document.body.classList.add('has-open-modal');
    if (!modal.hasAttribute('aria-label') && !modal.hasAttribute('aria-labelledby')) {
        const title = modal.querySelector('h2,h3,.sheet-title');
        if (title) {
            title.id ||= modalId + 'Title';
            modal.setAttribute('aria-labelledby', title.id);
        }
    }
    setTimeout(() => { if (modal === getTopModal() && !modal.contains(document.activeElement)) focusFirstElement(modal); }, 0);
}

export function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    if (modalId === 'iosAlertModal' && confirming) return;
    if (modal.contains(document.activeElement)) document.activeElement.blur();
    modal.classList.remove('active');
    modal.inert = false;
    modal.setAttribute('aria-hidden', 'true');
    modal.dispatchEvent(new Event('modal:closed'));
    const index = modalStack.lastIndexOf(modalId);
    if (index >= 0) modalStack.splice(index, 1);
    const restore = modalLastFocus.get(modalId);
    modalLastFocus.delete(modalId);
    // Closing the underlying sheet while its confirmation is open transfers
    // focus restoration to that confirmation rather than a now-hidden button.
    if (index >= 0 && index < modalStack.length) {
        modalLastFocus.set(modalStack[index], restore);
        return;
    }
    const topModal = getTopModal();
    if (topModal) {
        topModal.inert = false;
    } else {
        document.body.classList.remove('has-open-modal');
        setPageInert(false);
    }
    const fallback = restore?.();
    if (fallback instanceof HTMLElement && (!topModal || topModal.contains(fallback))) {
        fallback.focus({ preventScroll: true });
    } else if (topModal) focusFirstElement(topModal);
    else document.querySelector('.view-section.active .generate-btn, .user-content .generate-btn, [data-command-click="copyMailbox"]')?.focus({ preventScroll: true });
}

export function openIOSAlert(title, desc, confirmCallback, confirmLabel = '删除', { destructive = true } = {}) {
    const titleEl = document.getElementById('iosAlertTitle');
    const descEl = document.getElementById('iosAlertDesc');
    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = desc;
    const confirm = document.getElementById('iosAlertConfirmBtn');
    confirm.textContent = confirmLabel;
    confirm.classList.toggle('destruct', destructive);
    pendingAlertAction = confirmCallback;
    openModal('iosAlertModal');
}

function closeIOSAlert() {
    closeModal('iosAlertModal');
    pendingAlertAction = null;
}

async function confirmIOSAlert() {
    if (!pendingAlertAction || confirming) return;
    const action = pendingAlertAction;
    const confirm = document.getElementById('iosAlertConfirmBtn');
    const cancel = document.querySelector('#iosAlertModal .ios-alert-btn:first-child');
    const label = confirm.textContent;
    confirming = true;
    confirm.disabled = true; cancel.disabled = true;
    confirm.textContent = '处理中…';
    try {
        await action();
        confirming = false;
        closeIOSAlert();
    } catch (error) { showToast(error.message || '操作失败，请重试'); }
    finally { confirming = false; confirm.disabled = false; cancel.disabled = false; confirm.textContent = label; }
}

export function initIOSAlert() {
    const confirmBtn = document.getElementById('iosAlertConfirmBtn');
    if (confirmBtn) confirmBtn.onclick = confirmIOSAlert;
    const cancelBtn = document.querySelector('#iosAlertModal .ios-alert-btn:first-child');
    if (cancelBtn) cancelBtn.onclick = closeIOSAlert;
}

export function initModalA11y() {
    ensureModalA11y();
}
