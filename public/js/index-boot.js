import { getRedirectUrl } from './auth.js';

// Only the landing page for the signed-in role is valid, even for deep links.
export function chooseIndexRedirect(user) {
    return getRedirectUrl(user);
}

export async function bootIndexPage({ checkSession, initTheme, location = window.location } = {}) {
    if (typeof initTheme === 'function') initTheme();
    try {
        const user = await checkSession();
        location.href = chooseIndexRedirect(user);
    } catch (error) {
        console.error('Session check failed:', error);
        renderIndexFailure('会话检查失败，请重试', location);
    }
}

export function renderIndexFailure(message = '加载失败，请重试', location = window.location) {
    const text = document.querySelector('.loading-text');
    if (text) text.textContent = message;
    if (document.querySelector('.loading-retry')) return;
    const container = document.querySelector('.loading-container');
    if (!container) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'loading-retry';
    button.textContent = '重试';
    button.addEventListener('click', () => location.reload());
    container.appendChild(button);
}
