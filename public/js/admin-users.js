import { actions } from './page-actions.js';
import { fillUserModal, readUserFormData, validateUserForm } from './admin-user-form.js';
import { renderUserTableView } from './admin-user-table.js';
import { canManageUsers, isLockedUser, renderDomainOptions } from './admin-utils.js';
import { runExclusive, updateBatchProgress } from './async-actions.js';
import { renderUiState } from './ui-state.js';
export const createAdminUsersController = ({ state, deps, domainSelector }) => {
    const { userAPI, showToast, openIOSAlert, openModal, closeModal, animateDelete } = deps;
    let loadController = null;
    const mailboxLoads = new Set();
    function ensureManageAccess(user = null) {
        if (!canManageUsers(state)) return false;
        if (user && isLockedUser(user)) {
            showToast('超级管理员不可修改');
            return false;
        }
        return true;
    }
    async function loadUsers() {
        loadController?.abort();
        const controller = new AbortController();
        loadController = controller;
        const { page, limit } = state.usersPage;
        document.getElementById('userTableBody').setAttribute('aria-busy', 'true');
        try {
            const response = await userAPI.getUsers({ page, limit, offset: (page - 1) * limit }, { signal: controller.signal });
            if (controller !== loadController) return;
            state.users = response.users.sort((a, b) => Number(isLockedUser(b)) - Number(isLockedUser(a)));
            Object.assign(state.usersPage, response.pagination);
            if (page > state.usersPage.totalPages) { state.usersPage.page = state.usersPage.totalPages; return loadUsers(); }
            const visible = new Set(state.users.map((user) => user.id));
            state.selectedUserIds.forEach((id) => { if (!visible.has(id)) state.selectedUserIds.delete(id); });
            if (!canManageUsers(state)) state.selectedUserIds.clear();
            renderUserTable();
            renderUserPagination();
            for (const id of state.expandedUserIds) if (visible.has(id)) void loadUserMailboxes(id);
        } catch (error) {
            if (error.name === 'AbortError') return;
            document.getElementById('userTableBody').innerHTML = renderUiState({ title: error.message || '加载用户失败', tone: 'error' })
                + '<button class="text-button retry-table" data-command-click="retryUsers">重试</button>';
        } finally {
            if (controller === loadController) document.getElementById('userTableBody').setAttribute('aria-busy', 'false');
        }
    }

    async function loadUserMailboxes(id) {
        if (mailboxLoads.has(id)) return;
        mailboxLoads.add(id);
        try {
            const response = await userAPI.getUserMailboxes(id);
            const user = state.users.find((item) => item.id === id);
            if (user) { user.mailboxes = response.mailboxes; user.mailboxesError = null; }
        } catch (error) {
            const user = state.users.find((item) => item.id === id);
            if (user) user.mailboxesError = error.message;
        } finally { mailboxLoads.delete(id); renderUserTable(); }
    }

    function renderUserPagination() {
        const page = state.usersPage;
        const info = document.getElementById('userPageInfo');
        info.textContent = `第 ${page.page}/${page.totalPages} 页 · ${page.total} 位用户`;
        document.getElementById('userPrevBtn').disabled = page.page <= 1;
        document.getElementById('userNextBtn').disabled = page.page >= page.totalPages;
    }

    function renderUserTable() {
        renderUserTableView({
            state,
            deps,
            canManageUsers: () => canManageUsers(state),
            isLockedUser,
            updateUserBatchBar,
        });
    }

    function updateUserBatchBar() {
        const count = state.selectedUserIds.size;
        document.getElementById('selectedUsersCount').textContent = count;
        const bar = document.getElementById('userBatchBar');
        if (count > 0 && canManageUsers(state)) bar.classList.add('show');
        else bar.classList.remove('show');
    }

    function registerActions() {
        actions.retryUsers = loadUsers;
        actions.gotoUserPage = (direction) => {
            const page = state.usersPage;
            const next = page.page + (direction === 'next' ? 1 : -1);
            if (next < 1 || next > page.totalPages) return;
            page.page = next; state.selectedUserIds.clear(); state.expandedUserIds.clear();
            void loadUsers();
        };
        actions.toggleExpand = toggleExpand;
        actions.toggleSelectUser = toggleSelectUser;
        actions.toggleSelectAllUsers = toggleSelectAllUsers;
        actions.cancelUserSelection = cancelUserSelection;
        actions.toggleSendPermission = id => runExclusive('can-send-' + id, () => toggleSendPermission(id));
        actions.changeUserStatus = (id, status) => runExclusive('status-' + id, () => changeUserStatus(id, status));
        actions.deleteUser = deleteUser;
        actions.batchDeleteUsers = batchDeleteUsers;
        actions.openUserModal = openUserModal;
        actions.openEditUser = openEditUser;
        actions.saveUser = () => {
            const save = () => runExclusive('save-user', saveUser, { button: document.querySelector('[data-command-click="saveUser"]'), label: '保存中…' });
            if (document.getElementById('editUserId').value && document.getElementById('inputPassword').value) {
                return openIOSAlert('更新登录密码？', '保存后，用户的原密码将失效。', save, '保存');
            }
            return save();
        };
        actions.openAssignModal = openAssignModal;
        actions.confirmAssignEmail = () => runExclusive('assign-mailbox', confirmAssignEmail, { button: document.querySelector('[data-command-click="confirmAssignEmail"]'), label: '分配中…' });
        actions.deleteSubEmail = deleteSubEmail;
    }

    function toggleExpand(userId, event) {
        if (event?.target.closest('button, .ios-switch, select, .custom-checkbox')) return;
        const user = state.users.find((item) => item.id === userId);
        if (user && isLockedUser(user)) return;
        if (state.expandedUserIds.has(userId)) state.expandedUserIds.delete(userId);
        else state.expandedUserIds.add(userId);
        renderUserTable();
        if (state.expandedUserIds.has(userId) && user?.mailboxes === null) void loadUserMailboxes(userId);
    }

    function toggleSelectUser(id) {
        if (!canManageUsers(state)) return;
        const user = state.users.find((item) => item.id === id);
        if (!user || isLockedUser(user)) return;
        if (state.selectedUserIds.has(id)) state.selectedUserIds.delete(id);
        else state.selectedUserIds.add(id);
        renderUserTable();
    }

    function toggleSelectAllUsers() {
        if (!canManageUsers(state)) return;
        const selectableUsers = state.users.filter((user) => !isLockedUser(user));
        if (state.selectedUserIds.size === selectableUsers.length) {
            state.selectedUserIds.clear();
        } else {
            selectableUsers.forEach((user) => state.selectedUserIds.add(user.id));
        }
        renderUserTable();
    }

    function cancelUserSelection() {
        if (!canManageUsers(state)) return;
        state.selectedUserIds.clear();
        renderUserTable();
    }

    async function toggleSendPermission(userId) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        try {
            await userAPI.update(userId, { can_send: !user.can_send });
            user.can_send = !user.can_send;
            renderUserTable();
            showToast(user.can_send ? '已允许发件' : '已禁止发件');
        } catch (error) {
            showToast(error.message || '操作失败');
        }
    }

    async function changeUserStatus(userId, status) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        const select = document.querySelector('#user-block-' + userId + ' .status-select');
        select.disabled = true;
        try {
            await userAPI.update(userId, { status });
            user.status = status;
            renderUserTable();
            showToast('状态已更新');
        } catch (error) {
            select.value = user.status;
            showToast(error.message || '操作失败');
        } finally { select.disabled = false; }
    }

    function deleteUser(userId) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        openIOSAlert('删除 ' + user.username + '？', '账户、专属邮箱及其邮件将永久删除。共享邮箱会保留。', () => removeUser(userId));
    }

    async function removeUser(userId) {
        try {
            await userAPI.delete(userId);
            animateDelete(document.getElementById(`user-block-${userId}`), () => {
                state.users = state.users.filter((user) => user.id !== userId);
                state.selectedUserIds.delete(userId);
                renderUserTable();
            });
            showToast('已删除用户');
            await loadUsers();
        } catch (error) {
            showToast(error.message || '删除失败');
        }
    }

    function batchDeleteUsers() {
        if (!canManageUsers(state)) return showToast('无权限');
        const count = state.selectedUserIds.size;
        if (count === 0) return;
        openIOSAlert(`删除 ${count} 位用户？`, '账户、专属邮箱及其邮件将永久删除。共享邮箱会保留。', () => removeSelectedUsers(count));
    }

    async function removeSelectedUsers(count) {
        try {
            const ids = Array.from(state.selectedUserIds);
            const result = await userAPI.batchDelete(ids, { onProgress: updateBatchProgress });
            const succeeded = new Set(result.results.filter((item) => item.success).map((item) => item.id));
            state.users = state.users.filter((user) => !succeeded.has(user.id));
            succeeded.forEach((id) => state.selectedUserIds.delete(id));
            renderUserTable();
            await loadUsers();
            showToast(result.fail_count ? `删除 ${result.success_count} 位，失败 ${result.fail_count} 位：${result.results.find((item) => !item.success).error}` : `已删除 ${result.success_count} 位用户`);
        } catch (error) {
            showToast(error.message || '删除失败');
        }
    }

    function openUserModal() {
        if (!canManageUsers(state)) return showToast('无权限');
        fillUserModal({ id: '', name: '', username: '', quota: 10, canSend: false });
        const domainSelect = document.getElementById('inputInitialDomain');
        renderDomainOptions(domainSelect, domainSelector.getSelectedDomain(), domainSelector, deps.escapeHtml);
        openModal('userModal');
    }

    function openEditUser(userId) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        fillUserModal({ id: user.id, name: user.name || '', username: user.username, quota: user.quota ?? 10, canSend: user.can_send });
        openModal('userModal');
    }

    async function saveUser() {
        if (!canManageUsers(state)) return showToast('无权限');
        const data = readUserFormData();
        const error = validateUserForm(data);
        if (error) return showToast(error);
        try {
            const result = data.id ? await userAPI.update(data.id, data) : await userAPI.create(data);
            closeModal('userModal');
            if (result.assignmentError) showToast('用户已创建，但初始邮箱分配失败：' + result.assignmentError);
            else showToast(data.id ? '已更新' : '已创建');
            await loadUsers();
        } catch (error) {
            showToast(error.message || '保存失败');
        }
    }

    function openAssignModal(userId) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        document.getElementById('assignUserId').value = userId;
        document.getElementById('assignPrefix').value = '';
        renderDomainOptions(document.getElementById('assignDomain'), domainSelector.getSelectedDomain(), domainSelector, deps.escapeHtml);
        openModal('assignEmailModal');
    }

    async function confirmAssignEmail() {
        if (!canManageUsers(state)) return showToast('无权限');
        const userId = parseInt(document.getElementById('assignUserId').value);
        const prefix = document.getElementById('assignPrefix').value.trim();
        if (!prefix) return showToast('请输入前缀');
        try {
            await userAPI.assignMailbox(userId, prefix, document.getElementById('assignDomain').value);
            closeModal('assignEmailModal');
            loadUsers();
            showToast('分配成功');
        } catch (error) {
            showToast(error.message || '分配失败');
        }
    }

    function deleteSubEmail(userId, mailboxId) {
        const user = state.users.find((item) => item.id === userId);
        if (!user || !ensureManageAccess(user)) return;
        openIOSAlert('取消分配？', '该用户将失去邮箱访问权限。邮箱及其他用户的权限会保留。', () => removeSubEmail(userId, mailboxId), '取消分配');
    }

    async function removeSubEmail(userId, mailboxId) {
        try {
            await userAPI.removeMailbox(userId, mailboxId);
            animateDelete(document.getElementById(`email-item-${userId}-${mailboxId}`), () => loadUsers());
            showToast('已取消分配');
        } catch (error) {
            showToast(error.message || '删除失败');
        }
    }

    registerActions();
    return { loadUsers, renderUserTable };
};
