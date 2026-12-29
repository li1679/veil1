import { request } from './api-core.js';

export const authAPI = {
    async getSession(options) {
        return request('/api/session', options);
    },

    async login(username, password, { turnstileToken, onResponse } = {}) {
        return request('/api/login', {
            method: 'POST',
            timeoutMs: 15000,
            onResponse,
            body: JSON.stringify({ username, password, turnstileToken }),
        });
    },

    async logout() {
        return request('/api/logout', { method: 'POST' });
    },
};

export const domainAPI = {
    async getDomains() {
        return request('/api/domains');
    },
};

export const quotaAPI = {
    async get() {
        return request('/api/user/quota');
    },
};
