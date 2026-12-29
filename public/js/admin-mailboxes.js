import { actions } from './page-actions.js';
import { ALL_MAILBOX_PAGE_SIZE_OPTIONS } from './admin-state.js';
import { renderAllMailboxesView, renderEmailPagination } from './admin-mailbox-table.js';
import { createMailboxViewerController } from './admin-mailbox-viewer.js';
import { registerMailboxEditors } from './admin-mailbox-editors.js';
import { getAvailableDomains, resetEmailPage } from './admin-utils.js';
import { runExclusive } from './async-actions.js';
import { renderUiState } from './ui-state.js';

export const createAdminMailboxController = ({ state, deps, domainSelector, inbox, home }) => {
    const { adminMailboxAPI, showToast, openIOSAlert, animateDelete } = deps;
    createMailboxViewerController({ state, deps, inbox });

    async function loadAllMailboxes() {
        const requestSeq = ++state.allMailboxesLoadSeq;
        abortPreviousLoad();
        state.allMailboxesLoadController = new AbortController();
        document.getElementById('emailListBody').setAttribute('aria-busy', 'true');
        try {
            const response = await adminMailboxAPI.getAllMailboxes(readMailboxFilters(), { signal: state.allMailboxesLoadController.signal });
            if (requestSeq !== state.allMailboxesLoadSeq) return;
            state.allMailboxes = response.mailboxes || [];
            syncEmailPageState(response.pagination || null);
            if (shouldReloadPreviousPage()) return loadAllMailboxes();
            syncSelectionStateWithCurrentPage();
            renderAllMailboxes();
            renderEmailPagination(state);
            renderDomainFilter();
        } catch (error) {
            if (error?.name === 'AbortError') return;
            document.getElementById('emailListBody').innerHTML = renderUiState({ title: error.message || '加载邮箱失败', tone: 'error' })
                + '<button class="text-button retry-table" data-command-click="filterAllEmails">重试</button>';
        } finally {
            if (requestSeq === state.allMailboxesLoadSeq) document.getElementById('emailListBody').setAttribute('aria-busy', 'false');
        }
    }

    function abortPreviousLoad() {
        if (!state.allMailboxesLoadController) return;
        state.allMailboxesLoadController.abort();
    }

    function readMailboxFilters() {
        return {
            domain: document.getElementById('domainFilter')?.value || '',
            created_by: document.getElementById('userFilter').value,
            search: document.getElementById('emailSearchInput')?.value || '',
            limit: state.allMailboxesPageState.limit,
            page: state.allMailboxesPageState.page,
        };
    }

    function shouldReloadPreviousPage() {
        const pageState = state.allMailboxesPageState;
        if (state.allMailboxes.length > 0 || pageState.total <= 0 || pageState.page <= pageState.totalPages) return false;
        pageState.page = pageState.totalPages;
        return true;
    }

    function renderDomainFilter() {
        const filter = document.getElementById('domainFilter');
        if (!filter) return;
        const currentValue = filter.value;
        filter.innerHTML = '<option value="">全部域名</option>' + getAvailableDomains(domainSelector).map((domain) => {
            const safeDomain = deps.escapeHtml(domain);
            return `<option value="${safeDomain}" ${domain === currentValue ? 'selected' : ''}>${safeDomain}</option>`;
        }).join('');
    }

    function renderAllMailboxes() {
        renderAllMailboxesView({ state, deps, updateEmailBatchBar });
    }

    let filterRevision = 0;
    async function loadUserFilter() {
        const revision = ++filterRevision;
        try {
            const users = await deps.userAPI.getUserOptions();
            if (revision !== filterRevision) return;
            const select = document.getElementById('userFilter');
            const current = select.value;
            const options = users.map(user => new Option(user.username, String(user.id), false, String(user.id) === current));
            select.replaceChildren(new Option('全部用户', ''), ...options);
            if (select.value !== current) actions.filterAllEmails();
        } catch (error) { showToast(error.message || '加载用户筛选失败'); }
    }

    function syncEmailPageState(pagination = null) {
        if (pagination) return applyServerPagination(pagination);
        const pageState = state.allMailboxesPageState;
        pageState.hasMore = state.allMailboxes.length >= pageState.limit;
        pageState.totalPages = Math.max(1, pageState.page + (pageState.hasMore ? 1 : 0));
        pageState.total = (pageState.page - 1) * pageState.limit + state.allMailboxes.length;
    }

    function applyServerPagination(pagination) {
        const pageState = state.allMailboxesPageState;
        const limit = Number(pagination.limit);
        const page = Number(pagination.page);
        const total = Number(pagination.total);
        const totalPages = Number(pagination.totalPages);
        if (Number.isFinite(limit) && limit > 0) pageState.limit = limit;
        if (Number.isFinite(page) && page > 0) pageState.page = page;
        if (Number.isFinite(total) && total >= 0) pageState.total = total;
        pageState.hasMore = Boolean(pagination.hasMore);
        pageState.totalPages = Number.isFinite(totalPages) && totalPages > 0
            ? totalPages
            : Math.max(1, Math.ceil((Number.isFinite(total) ? total : 0) / pageState.limit));
    }

    function syncSelectionStateWithCurrentPage() {
        const pageIds = new Set((state.allMailboxes || []).map((item) => item.id));
        state.selectedEmailIds.forEach((id) => { if (!pageIds.has(id)) state.selectedEmailIds.delete(id); });
        state.expandedEmailDetails.forEach((id) => { if (!pageIds.has(id)) state.expandedEmailDetails.delete(id); });
    }

    function updateEmailBatchBar() {
        const count = state.selectedEmailIds.size;
        document.getElementById('selectedEmailsCount').textContent = count;
        const bar = document.getElementById('emailBatchBar');
        if (count > 0) bar.classList.add('show');
        else bar.classList.remove('show');
    }

    function registerActions() {
        actions.gotoEmailPage = gotoEmailPage;
        actions.changeEmailPageSize = changeEmailPageSize;
        actions.toggleSelectEmail = toggleSelectEmail;
        actions.toggleEmailDetails = toggleEmailDetails;
        actions.toggleSelectAllEmails = toggleSelectAllEmails;
        actions.cancelEmailSelection = cancelEmailSelection;
        actions.toggleLoginAllowed = (id) => runExclusive(`mailbox-login-${id}`, () => toggleLoginAllowed(id));
        actions.deleteSingleMailbox = deleteSingleMailbox;
        actions.batchDeleteEmails = batchDeleteEmails;
        actions.batchToggleLoginEmails = (allow) => runExclusive('batch-mailbox-login', () => batchToggleLoginEmails(allow));
        actions.filterAllEmails = () => { resetEmailPage(state); loadAllMailboxes(); };
        actions.filterByDomain = actions.filterAllEmails;
        actions.filterByUser = actions.filterAllEmails;
    }

    function gotoEmailPage(direction) {
        const pageState = state.allMailboxesPageState;
        const totalPages = Math.max(1, Number(pageState.totalPages) || 1);
        if (direction === 'prev' && pageState.page > 1) pageState.page -= 1;
        else if (direction === 'next' && (pageState.page < totalPages || pageState.hasMore)) pageState.page += 1;
        else if (Number.isInteger(Number(direction)) && Number(direction) >= 1 && Number(direction) <= totalPages) pageState.page = Number(direction);
        else return;
        state.selectedEmailIds.clear();
        state.expandedEmailDetails.clear();
        loadAllMailboxes();
    }

    function changeEmailPageSize(limitValue) {
        const limit = Number(limitValue);
        if (!Number.isFinite(limit) || !ALL_MAILBOX_PAGE_SIZE_OPTIONS.includes(limit)) return;
        if (limit === state.allMailboxesPageState.limit) return;
        state.allMailboxesPageState.limit = limit;
        resetEmailPage(state);
        loadAllMailboxes();
    }

    function toggleSelectEmail(id) {
        if (state.selectedEmailIds.has(id)) state.selectedEmailIds.delete(id);
        else state.selectedEmailIds.add(id);
        renderAllMailboxes();
    }

    function toggleEmailDetails(id) {
        if (state.expandedEmailDetails.has(id)) state.expandedEmailDetails.delete(id);
        else state.expandedEmailDetails.add(id);
        renderAllMailboxes();
    }

    function toggleSelectAllEmails() {
        if (state.selectedEmailIds.size === state.allMailboxes.length && state.allMailboxes.length > 0) {
            state.selectedEmailIds.clear();
        } else {
            state.allMailboxes.forEach((mailbox) => state.selectedEmailIds.add(mailbox.id));
        }
        renderAllMailboxes();
    }

    function cancelEmailSelection() {
        state.selectedEmailIds.clear();
        renderAllMailboxes();
    }

    async function toggleLoginAllowed(id) {
        const mailbox = state.allMailboxes.find((item) => item.id === id);
        if (!mailbox) return;
        try {
            await adminMailboxAPI.update(id, { is_login_allowed: !mailbox.is_login_allowed });
            mailbox.is_login_allowed = !mailbox.is_login_allowed;
            renderAllMailboxes();
            showToast(mailbox.is_login_allowed ? '已允许登录' : '已禁止登录');
        } catch (error) {
            showToast(error.message || '操作失败');
        }
    }

    function deleteSingleMailbox(id) {
        const target = state.allMailboxes.find((item) => item.id === id);
        openIOSAlert('删除邮箱？', (target?.address || '此邮箱') + ' 及全部邮件将永久删除，所有用户都将失去访问权限。', () => removeSingleMailbox(id, target?.address || ''));
    }

    async function removeSingleMailbox(id, targetAddress) {
        try {
            await adminMailboxAPI.delete(id);
            animateDelete(document.getElementById(`email-row-${id}`), () => finalizeMailboxRemoval([id]));
            home.applyMailboxDeletionsToHome([targetAddress]);
            showToast('已删除');
        } catch (error) {
            showToast(error.message || '删除失败');
        }
    }

    function finalizeMailboxRemoval(ids) {
        const idSet = new Set(ids);
        ids.forEach((id) => {
            state.selectedEmailIds.delete(id);
            state.expandedEmailDetails.delete(id);
        });
        state.allMailboxes = state.allMailboxes.filter((item) => !idSet.has(item.id));
        renderAllMailboxes();
        if (state.allMailboxes.length === 0 && state.allMailboxesPageState.page > 1) state.allMailboxesPageState.page -= 1;
        void loadAllMailboxes();
    }

    function batchDeleteEmails() {
        const count = state.selectedEmailIds.size;
        if (count === 0) return;
        openIOSAlert(`删除 ${count} 个邮箱？`, '这些邮箱及全部邮件将永久删除，所有用户都将失去访问权限。', () => removeSelectedMailboxes(count));
    }

    async function removeSelectedMailboxes(count) {
        try {
            const ids = Array.from(state.selectedEmailIds);
            const result = await adminMailboxAPI.batchDelete(ids);
            const succeeded = result.results.filter((item) => item.success).map((item) => item.id);
            const successfulAddresses = succeeded.map((id) => state.allMailboxes.find((item) => item.id === id)?.address).filter(Boolean);
            finalizeMailboxRemoval(succeeded);
            home.applyMailboxDeletionsToHome(successfulAddresses);
            showToast(result.fail_count ? `已删除 ${result.success_count} 个，失败 ${result.fail_count} 个：${result.results.find((item) => !item.success).error}` : `已删除 ${result.success_count} 个邮箱`);
        } catch (error) {
            showToast(error.message || '删除失败');
        }
    }

    async function batchToggleLoginEmails(allow) {
        const count = state.selectedEmailIds.size;
        if (count === 0) return;
        try {
            const ids = Array.from(state.selectedEmailIds);
            const result = await adminMailboxAPI.batchUpdateLogin(ids, allow);
            const succeeded = new Set(result.results.filter((item) => item.success).map((item) => item.address));
            for (const mailbox of state.allMailboxes) {
                if (!succeeded.has(mailbox.address)) continue;
                mailbox.is_login_allowed = allow;
                state.selectedEmailIds.delete(mailbox.id);
            }
            renderAllMailboxes();
            showToast(result.fail_count > 0
                ? `已更新 ${result.success_count} 个，失败 ${result.fail_count} 个`
                : (allow ? `已允许 ${result.success_count} 个邮箱登录` : `已禁止 ${result.success_count} 个邮箱登录`));
        } catch (error) {
            showToast(error.message || '操作失败');
        }
    }

    registerActions();
    registerMailboxEditors({ state, deps, loadAllMailboxes, renderAllMailboxes });
    return { loadAllMailboxes, loadUserFilter, renderAllMailboxes, renderDomainFilter };
};
