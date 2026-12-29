import { actions } from './page-actions.js';
import { syncRows } from './rows.js';
import { HISTORY_FETCH_LIMIT } from './mailbox-config.js';
import { bindHistoryActions, renderHistoryEmpty, renderHistoryItem } from './history-renderer.js';
import { renderUiState } from './ui-state.js';
import { showBulkResult } from './bulk-result-modal.js';
import { runExclusive, updateBatchProgress } from './async-actions.js';

const element = id => document.getElementById(id);

export function createHomeController(options) {
    const desk = new MailboxDesk(options);
    const { domainSelector, state, inbox, deps, refreshQuota } = options;
    const { openIOSAlert, copyText } = deps;
    domainSelector.onChange(() => desk.syncGenerateButton());
    Object.assign(actions, {
        generateEmail: () => desk.generateEmail(),
        restoreEmail: email => desk.restoreEmail(email),
        scrollToInbox: () => element('inboxSection').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }),
        loadMoreHistory: () => desk.loadHistory({ append: true }),
        retryDomains: () => domainSelector.loadDomains(),
        retryHistory: () => desk.loadHistory(),
        setExpiry(btn, value, index) {
            state.selectedExpiry = value;
            for (const button of btn.parentElement.querySelectorAll('.segment-btn')) {
                button.classList.toggle('active', button === btn);
                button.setAttribute('aria-pressed', String(button === btn));
            }
            btn.parentElement.querySelector('.segment-bg').style.transform = `translateX(${index * 100}%)`;
        },
        togglePin: id => runExclusive('pin-' + id, () => desk.togglePin(id)),
        confirmDeleteHistory(id) {
            const target = state.emailHistory.find(item => String(item.id) === id);
            if (target) openIOSAlert('删除邮箱？', target.email + (refreshQuota
                ? ' 将从列表移除。若没有其他用户，邮箱和邮件将永久删除。'
                : ' 及全部邮件将永久删除，其他用户也无法再访问。'), () => desk.deleteHistoryItem(id));
        },
        confirmClearHistory() {
            if (state.emailHistory.length || desk.hasMore) openIOSAlert('清空全部邮箱？', refreshQuota
                ? '移除全部邮箱，包括未加载的记录。专属邮箱及邮件将永久删除。'
                : '永久删除列表中的所有邮箱及邮件，包括未加载的记录，其他用户也无法再访问。', () => desk.clearHistory(), '全部清空');
        },
        async copyEmail() { if (state.currentEmail && await copyText(state.currentEmail)) inbox.prioritize(); },
        copyMailboxAddress(address, event) {
            event?.preventDefault();
            event?.stopPropagation();
            if (address) copyText(address);
        },
        confirmClearInbox() {
            const email = state.currentEmail;
            if (email) openIOSAlert('清空收件箱？', email + ' 的全部邮件将永久删除，邮箱地址会保留。', () => desk.clearInbox(email), '清空');
        },
    });
    bindHistoryActions(element('historyListContainer'), actions);
    return desk;
}

class MailboxDesk {
    generating = false;
    offset = 0;
    hasMore = false;
    version = 0;
    selection = 0;

    constructor({ state, deps, domainSelector, inbox, getStorageKey, scope, refreshQuota, updateUserInfo }) {
        this.state = state;
        this.deps = deps;
        this.domains = domainSelector;
        this.inbox = inbox;
        this.key = getStorageKey(state);
        this.scope = scope;
        this.refreshQuota = refreshQuota;
        this.updateUserInfo = updateUserInfo;
    }

    syncGenerateButton() {
        const button = document.querySelector('.generate-btn');
        const { currentUser } = this.state;
        const unavailable = !this.domains.getDomains().length;
        const exhausted = this.refreshQuota && currentUser && currentUser.quotaUsed >= currentUser.quota;
        button.disabled = Boolean(this.generating || unavailable || exhausted);
        button.textContent = this.generating ? '生成中…' : '立即生成';
        button.setAttribute('aria-busy', String(this.generating));
        element('generateHint').textContent = unavailable ? '暂无可用域名，重新加载后再生成'
            : exhausted ? '邮箱配额已用完，删除邮箱或联系管理员调整配额' : '生成后即可复制地址并接收邮件';
        element('retryDomainsBtn').classList.toggle('is-hidden', !unavailable);
    }

    setCurrentEmail(email) {
        this.state.currentEmail = email;
        this.selection++;
        if (email) this.deps.setStorage(this.key, email);
        else this.deps.removeStorage(this.key);
        const [prefix, domain] = (email || '').split('@');
        element('prefixText').textContent = prefix || '先生成一个邮箱';
        element('suffixText').textContent = domain ? '@' + domain : '';
        element('fullEmailDisplay').classList.toggle('visible', Boolean(email));
        element('actionButtons').classList.toggle('disabled', !email);
        document.querySelector('.email-display-container').setAttribute('aria-disabled', String(!email));
        this.renderHistory();
    }

    restoreEmail(email) {
        this.setCurrentEmail(email);
        if (!email) {
            this.inbox.stopInboxPoll();
            this.inbox.renderInbox([]);
        } else if (!element('view-home') || element('view-home').classList.contains('active')) {
            this.inbox.startInboxPoll();
        }
    }

    async generateEmail() {
        if (this.generating || !this.domains.getDomains().length) return;
        const { mailboxAPI, showToast } = this.deps;
        const count = this.domains.getGenerateCount();
        const prefixMode = this.domains.getPrefixMode();
        const prefix = element('customInputBox').value.trim();
        if (count > 1 && prefixMode === 'custom') return showToast('自定义前缀不支持批量生成');
        if (prefixMode === 'custom' && !prefix) {
            element('customInputBox').focus();
            return showToast('请输入前缀');
        }
        this.generating = true;
        this.syncGenerateButton();
        try {
            const domain = this.domains.getDomainForGeneration();
            const length = this.domains.getPrefixLength();
            const expiry = this.state.selectedExpiry;
            let result;
            if (count > 1) {
                result = await mailboxAPI.generateBulk({ domain, prefixMode, length, expiry, count, randomDomain: this.domains.isRandomDomain() });
            } else {
                result = prefixMode === 'custom' ? await mailboxAPI.create(prefix, domain, expiry)
                    : await mailboxAPI.generate(domain, prefixMode, length, expiry);
            }
            if (this.refreshQuota && result.quota) {
                this.state.currentUser.quotaUsed = result.quota.used;
                this.state.currentUser.quota = result.quota.limit;
                this.updateUserInfo();
            }
            const addresses = count > 1 ? result.created.map(item => item.address) : [result.address];
            if (addresses.length) {
                this.addToHistory(addresses);
                this.restoreEmail(addresses[0]);
            }
            if (count > 1) {
                showBulkResult(result);
                showToast(`已生成 ${addresses.length} 个，失败 ${result.failedCount ?? result.failed_count ?? 0} 个`);
            } else showToast('邮箱已生成');
        } catch (error) {
            if (error.status === 429 || /邮箱上限/.test(error.message)) void this.refreshQuota?.();
            showToast(error.message || '生成失败');
        } finally {
            this.generating = false;
            this.syncGenerateButton();
        }
    }

    async loadHistory({ append = false } = {}) {
        if (append && !this.hasMore) return;
        this.request?.abort();
        const controller = new AbortController();
        this.request = controller;
        const { signal } = controller;
        const offset = append ? this.offset : 0;
        const more = element('historyLoadMore');
        more.disabled = true;
        const { version, selection, scope } = this;
        const { mailboxAPI, getStorage, formatTime, showToast } = this.deps;
        try {
            const { mailboxes } = await mailboxAPI.getMailboxes({ scope, limit: HISTORY_FETCH_LIMIT, offset }, { signal });
            if (signal.aborted) return;
            if (version !== this.version) return this.loadHistory();
            const incoming = mailboxes.map(row => ({
                id: row.id, email: row.address, time: formatTime(row.created_at),
                emailCount: row.email_count ?? 0, pinned: Boolean(row.is_pinned)
            }));
            const all = append ? [...this.state.emailHistory, ...incoming] : incoming;
            this.state.emailHistory = [...new Map(all.map(item => [item.email, item])).values()];
            this.offset = offset + mailboxes.length;
            this.hasMore = mailboxes.length === HISTORY_FETCH_LIMIT;
            more.classList.toggle('is-hidden', !this.hasMore);
            if (append || selection !== this.selection) return this.renderHistory();
            const last = getStorage(this.key, null);
            let preferred = incoming.find(item => item.email === last)?.email;
            if (last && !preferred) {
                const saved = await mailboxAPI.getMailboxes({ scope, search: last, limit: 1 }, { signal });
                if (signal.aborted || selection !== this.selection || version !== this.version) return;
                if (saved.mailboxes.some(item => item.address === last)) preferred = last;
            }
            this.restoreEmail(preferred || incoming[0]?.email || null);
        } catch (error) {
            if (error.name === 'AbortError') return;
            showToast(error.message || '加载历史失败');
            if (!this.state.emailHistory.length) element('historyListContainer').innerHTML =
                renderUiState({ title: '加载历史失败', tone: 'error', compact: true })
                + '<button class="text-button" data-command-click="retryHistory">重试</button>';
        } finally { if (!signal.aborted) more.disabled = false; }
    }

    addToHistory(addresses) {
        const added = new Set(addresses);
        const rows = addresses.map(email => ({ id: email, email, time: '刚刚', emailCount: 0, pinned: false }));
        this.state.emailHistory = [...rows, ...this.state.emailHistory.filter(item => !added.has(item.email))];
        this.version++;
        this.offset = this.state.emailHistory.length;
    }

    renderHistory() {
        const list = element('historyListContainer');
        const ordered = [...this.state.emailHistory].sort((a, b) => Number(b.pinned) - Number(a.pinned));
        if (ordered.length) syncRows(list, ordered, item => item.email, item => renderHistoryItem(item, this.state.currentEmail));
        else list.innerHTML = renderHistoryEmpty();
    }

    applyMailboxDeletionsToHome(addresses) {
        const deleted = new Set(addresses);
        this.version++;
        this.state.emailHistory = this.state.emailHistory.filter(item => !deleted.has(item.email));
        this.offset = this.state.emailHistory.length;
        if (deleted.has(this.state.currentEmail)) this.restoreEmail(null);
        else this.renderHistory();
        if (!this.offset && this.hasMore) void this.loadHistory();
    }

    async togglePin(id) {
        const item = this.state.emailHistory.find(entry => String(entry.id) === id);
        if (!item) return;
        try {
            const result = await this.deps.mailboxAPI.pin(item.email);
            item.pinned = Boolean(result.is_pinned);
            this.renderHistory();
        } catch (error) { this.deps.showToast(error.message || '置顶失败'); }
    }

    async deleteHistoryItem(id) {
        const item = this.state.emailHistory.find(entry => String(entry.id) === id);
        if (!item) return;
        await this.deps.mailboxAPI.delete(item.email);
        this.deps.animateDelete(element('history-' + id), () => this.applyMailboxDeletionsToHome([item.email]));
        this.deps.showToast('已删除邮箱');
        await this.refreshQuota?.();
    }

    async clearHistory() {
        try {
            await this.deps.mailboxAPI.clearAll({ scope: this.scope }, { onProgress: updateBatchProgress });
            this.state.emailHistory = [];
            this.version++;
            this.offset = 0;
            this.hasMore = false;
            element('historyLoadMore').classList.add('is-hidden');
            this.restoreEmail(null);
            this.deps.showToast('已清空');
        } catch (error) {
            this.deps.showToast(error.message || '清空失败');
            await this.loadHistory();
        }
        await this.refreshQuota?.();
    }

    async clearInbox(email) {
        await this.deps.emailAPI.clear(email);
        this.updateEmailCount(email, 0);
        if (email === this.state.currentEmail) {
            this.inbox.stopInboxPoll();
            this.inbox.renderInbox([]);
            this.inbox.startInboxPoll();
        }
        this.deps.showToast('已清空');
    }

    updateEmailCount(address, count) {
        const item = this.state.emailHistory.find(entry => entry.email === address);
        if (!item || item.emailCount === count || (count === 20 && item.emailCount > 20)) return;
        item.emailCount = count;
        const label = element('history-' + item.id)?.querySelector('.h-info > :last-child');
        if (label) label.textContent = `${item.time} • ${count} 封`;
    }
}
