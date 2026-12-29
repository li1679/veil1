import { authAPI } from './api-auth-domain.js';
import { request } from './api-core.js';
import { emailAPI } from './api-mailbox.js';

export const mailboxUserAPI = {
    changePassword(currentPassword, newPassword) {
        return request('/api/mailbox/password', { method: 'PUT', body: JSON.stringify({ currentPassword, newPassword }) });
    },
    async getMyMailbox() {
        const session = await authAPI.getSession();
        const address = session.mailbox_address || session.username || '';
        return { address };
    },

    async getMyEmails(options = {}) {
        return emailAPI.getEmails(null, options);
    },

    async getEmail(id, options = {}) {
        return emailAPI.getEmail(id, options);
    },

    async deleteEmail(id) {
        return emailAPI.delete(id);
    },

    async send(from, fromName, to, subject, content) {
        return emailAPI.send(from, fromName, to, subject, content);
    },
};
