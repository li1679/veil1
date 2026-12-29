import { actions } from './page-actions.js';
import { showToast } from './common-toast.js';
import { copyText } from './common-clipboard.js';
import { closeModal, openIOSAlert } from './common-modal.js';
import { codeFor, renderInboxError, renderInboxList } from './inbox-renderer.js';

// Spend more of the polling budget just after an address is chosen or copied.
const INTERVALS = [2000, 7000, 16000, 30000];
const container = () => document.getElementById('inboxContainer');

export function createInboxController(options) {
    const inbox = new Inbox(options);
    document.addEventListener('visibilitychange', () => {
        if (!inbox.active) return;
        if (document.hidden) {
            inbox.cancelFetch();
            setStatus('页面隐藏，已暂停刷新');
        } else void inbox.loadInbox(true);
    });
    window.addEventListener('pagehide', () => inbox.stopInboxPoll());
    window.addEventListener('pageshow', event => {
        if (event.persisted && options.getActiveEmail() && !document.querySelector('#view-home:not(.active)')) {
            inbox.startInboxPoll();
        }
    });
    Object.assign(actions, {
        openMailDetail: id => inbox.openDetail(id),
        closeMailDetail: () => closeModal('mailDetailModal'),
        refreshInbox: () => inbox.refresh(),
    });
    return inbox;
}

class Inbox {
    emails = [];
    deleting = new Set();
    active = false;
    dueAt = 0;
    idle = 0;
    failures = 0;
    retryAt = 0;
    rateLimitUntil = 0;
    lastPriority = 0;
    detailRequest = 0;

    constructor({ emailAPI, getActiveEmail, onEmails }) {
        this.api = emailAPI;
        this.getAddress = getActiveEmail;
        this.onEmails = onEmails;
    }

    renderInbox(next, { etag = null, provisional = false } = {}) {
        this.emails = next;
        this.etag = etag;
        const address = this.getAddress();
        renderInboxList(container(), next);
        const count = document.getElementById('emailCount');
        if (count) count.textContent = `最近 ${next.length} 封`;
        if (address && !provisional) this.onEmails?.(next, address, next.length);
    }

    clearTimer() {
        clearTimeout(this.timer);
        this.dueAt = 0;
    }

    cancelFetch() {
        this.clearTimer();
        this.pending?.controller.abort();
        this.pending = null;
        setBusy(false);
    }

    schedule(wait) {
        this.clearTimer();
        if (!this.active || document.hidden || !this.getAddress()) return;
        const delay = Math.max(wait, this.retryAt - Date.now(), this.rateLimitUntil - Date.now());
        this.dueAt = Date.now() + delay;
        this.timer = setTimeout(() => void this.loadInbox(), delay);
    }

    prioritize() {
        if (!this.active || this.pending || this.failures || Date.now() - this.lastPriority < 30000) return;
        this.lastPriority = Date.now();
        this.idle = 0;
        if (this.dueAt > Date.now() + INTERVALS[0]) this.schedule(INTERVALS[0]);
    }

    receive(response, initial) {
        const oldId = this.emails[0]?.id ?? 0;
        if (!response.unchanged) this.renderInbox(response.emails, { etag: response.etag });
        const arrived = !response.unchanged && this.emails[0]?.id > oldId;
        this.idle = initial || arrived ? 0 : Math.min(this.idle + 1, INTERVALS.length - 1);
        this.failures = this.retryAt = 0;
        setStatus(`已更新 · ${INTERVALS[this.idle] / 1000} 秒后刷新`);
    }

    handleError(error) {
        if (error.status === 401 || error.status === 403) {
            this.stopInboxPoll();
            this.emails = [];
            this.etag = null;
            renderInboxError(container(), error.message);
            setStatus('访问已失效，请重新登录', 'error');
            return;
        }
        this.failures++;
        this.rateLimitUntil = Date.now() + (error.retryAfter || 0) * 1000;
        this.retryAt = Date.now() + Math.min(5000 * 2 ** this.failures, 60000);
        setStatus(error.message || '连接失败，稍后重试', 'error');
        if (!this.emails.length) {
            this.etag = null;
            renderInboxError(container(), error.message || '加载失败');
        }
    }

    async fetchInbox(task) {
        try {
            const headers = this.etag ? { 'If-None-Match': this.etag } : {};
            const result = await this.api.getEmails(task.address, { signal: task.controller.signal, headers });
            if (this.pending !== task || task.address !== this.getAddress()) return false;
            this.receive(result, task.initial);
            return true;
        } catch (error) {
            if (this.pending !== task || error.name === 'AbortError') return false;
            this.handleError(error);
            return false;
        } finally {
            if (this.pending === task) {
                this.pending = null;
                setBusy(false);
                this.schedule(this.failures ? 0 : INTERVALS[this.idle]);
            }
        }
    }

    loadInbox(initial = false) {
        if (!this.active || document.hidden || !this.getAddress()) return Promise.resolve(false);
        if (this.pending) return this.pending.promise;
        if (this.rateLimitUntil > Date.now() || (initial && this.retryAt > Date.now())) {
            this.schedule(0);
            setStatus('等待重试', 'error');
            return Promise.resolve(false);
        }
        this.clearTimer();
        setBusy(true);
        setStatus('刷新中…', 'loading');
        const task = { controller: new AbortController(), address: this.getAddress(), initial };
        this.pending = task;
        task.promise = this.fetchInbox(task);
        return task.promise;
    }

    stopInboxPoll() {
        this.active = false;
        this.detailRequest++;
        this.cancelFetch();
        setStatus(this.getAddress() ? '已暂停' : '选择邮箱后开始收件');
    }

    startInboxPoll() {
        this.stopInboxPoll();
        this.active = true;
        this.idle = 0;
        if (this.address !== this.getAddress()) {
            this.address = this.getAddress();
            this.failures = this.retryAt = this.lastPriority = 0;
            this.renderInbox([], { provisional: true });
        }
        if (!document.hidden) void this.loadInbox(true);
    }

    getCurrentEmails() { return this.emails; }
    getInboxEmailById(id) { return this.emails.find(mail => String(mail.id) === String(id)); }
    getEmailVerificationCode(mail) {
        return mail ? codeFor(mail) : null;
    }

    copyCode(id) {
        const code = this.getEmailVerificationCode(this.getInboxEmailById(id));
        return code ? copyText(code) : showToast('未找到验证码');
    }

    confirmDelete(id, onDeleted) {
        openIOSAlert('删除邮件？', '邮件及原件将永久删除，无法恢复。', () => this.deleteMail(id, onDeleted));
    }

    async deleteMail(id, onDeleted) {
        if (this.deleting.has(id)) return;
        const original = this.getAddress();
        this.deleting.add(id);
        try {
            await this.api.delete(id);
            showToast('已删除');
            if (onDeleted) return await onDeleted();
            if (original !== this.getAddress()) return;
            this.cancelFetch();
            this.renderInbox(this.emails.filter(mail => mail.id !== id), { provisional: true });
            await this.loadInbox();
        } finally { this.deleting.delete(id); }
    }

    async openDetail(id) {
        const current = ++this.detailRequest;
        try {
            const { openMailDetailById } = await import('./inbox-detail.js');
            if (current !== this.detailRequest) return;
            const error = await openMailDetailById(id, this.api);
            if (error) showToast(error.message || '加载失败');
        } catch (error) { showToast(error.message || '加载失败'); }
    }

    bindInboxActions() {
        const list = container();
        if (list.dataset.actionsBound) return;
        list.dataset.actionsBound = 'true';
        list.addEventListener('click', event => {
            const element = event.target.closest('[data-action]');
            if (!element || !list.contains(element)) return;
            const id = Number(element.dataset.id);
            if (!Number.isSafeInteger(id)) return;
            if (element.dataset.action === 'open-mail-detail') void this.openDetail(id);
            else if (element.dataset.action === 'copy-email-code') void this.copyCode(id);
            else if (element.dataset.action === 'delete-email-item') this.confirmDelete(id);
        });
    }

    async refresh() {
        if (await this.loadInbox()) showToast('已刷新');
    }
}

function setStatus(message, tone = '') {
    const status = document.getElementById('inboxStatus');
    status.textContent = message;
    status.dataset.tone = tone;
}

function setBusy(busy) {
    container()?.setAttribute('aria-busy', String(busy));
    for (const button of document.querySelectorAll('[data-command-click="refreshInbox"]')) {
        button.disabled = busy;
        button.querySelector('i')?.classList.toggle('spinning', busy);
    }
}
