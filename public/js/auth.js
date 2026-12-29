import { authAPI } from './api-auth-domain.js';

const redirects = { StrictAdmin: '/admin.html', User: '/user.html', MailboxUser: '/mailbox.html' };
let currentUser = null;

function mapRole(role, strict) {
    if (strict) return 'StrictAdmin';
    if (role === 'mailbox') return 'MailboxUser';
    if (role === 'admin' || role === 'user') return 'User';
    return role;
}

// One authoritative identity per document. Do not persist a second, potentially
// stale copy of account permissions or mailbox identities in localStorage.
export async function checkSession(options) {
    let session;
    try {
        session = await authAPI.getSession(options);
    } catch (error) {
        if (error.status !== 401 && error.status !== 403) throw error;
    }
    currentUser = null;
    if (session?.authenticated) {
        const role = mapRole(session.role, session.strictAdmin);
        currentUser = {
            id: session.user_id ?? session.userId,
            username: session.username,
            name: session.name || session.username,
            status: session.status || 'Active',
            role,
            canSend: Boolean(session.can_send ?? session.canSend),
            quota: session.quota ?? session.mailbox_limit ?? session.mailboxLimit,
            quotaUsed: session.quota_used ?? session.quotaUsed,
            mailboxAddress: session.mailbox_address || (role === 'MailboxUser' ? session.username : null),
            domains: session.domains,
        };
    }
    return currentUser;
}

export async function login(username, password, options) {
    try {
        const result = await authAPI.login(username, password, options);
        if (!result?.success || !['admin', 'user', 'mailbox'].includes(result.role)) {
            return { success: false, error: result?.error || '登录失败' };
        }
        return { success: true, user: { role: mapRole(result.role, result.role === 'admin') } };
    } catch (error) {
        const message = error.status === 0 ? '登录请求超时，请重试' : error.message || '登录失败';
        return { success: false, error: message };
    }
}

export async function logout() {
    try {
        await authAPI.logout();
        currentUser = null;
        location.replace('/login.html');
    } catch (error) {
        const { showToast } = await import('./common-toast.js');
        showToast(error.message || '退出失败，请重试');
    }
}

export function canSend(user = currentUser) { return Boolean(user?.canSend); }

export function getRedirectUrl(user = currentUser) {
    return Object.hasOwn(redirects, user?.role) ? redirects[user.role] : '/login.html';
}

async function requireAuth(role) {
    const user = await checkSession();
    if (user?.role === role) return user;
    location.replace(getRedirectUrl(user));
    return null;
}

export const requireAdmin = () => requireAuth('StrictAdmin');
export const requireUser = () => requireAuth('User');
export const requireMailboxUser = () => requireAuth('MailboxUser');
