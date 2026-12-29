import { login, checkSession, getRedirectUrl } from './auth.js';

const form = document.getElementById('loginForm');
const user = document.getElementById('loginUsername');
const password = document.getElementById('loginPassword');
const button = document.getElementById('loginBtn');
const error = document.getElementById('errorMsg');
const probe = new AbortController();
let challengeKey;
let widget;
let turnstileToken;

function showError(message) {
    error.textContent = message;
    error.classList.toggle('visible', Boolean(message));
}

function setupChallenge(response) {
    const sitekey = response.headers.get('X-Turnstile-Site-Key');
    if (!sitekey || challengeKey) return;
    challengeKey = sitekey;
    button.disabled = true;
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.addEventListener('load', () => {
        const host = document.createElement('div');
        host.className = 'challenge';
        form.insertBefore(host, error);
        widget = window.turnstile.render(host, {
            sitekey, theme: 'auto', size: 'flexible',
            callback(token) {
                turnstileToken = token;
                showError('');
                button.disabled = false;
            },
            'expired-callback'() { resetChallenge(); },
            'error-callback'() {
                button.disabled = true;
                turnstileToken = undefined;
                showError('验证失败，请刷新重试');
            }
        });
    });
    script.addEventListener('error', () => showError('验证组件加载失败，请刷新重试'));
    document.head.append(script);
}

function resetChallenge() {
    turnstileToken = undefined;
    button.disabled = Boolean(challengeKey);
    if (widget != null) window.turnstile.reset(widget);
}

checkSession({ signal: probe.signal, onResponse: setupChallenge }).then(session => {
    if (session && !probe.signal.aborted) location.replace(getRedirectUrl(session));
}).catch(() => { /* The sign-in form works independently of the session probe. */ });

requestAnimationFrame(() => {
    import('./aurora.js').then(({ startAurora, initCard3D }) => {
        startAurora();
        initCard3D('loginCard');
    }).catch(error => console.warn('Login animation unavailable:', error));
});

user.setAttribute('aria-label', '用户名');
password.setAttribute('aria-label', '密码');
button.disabled = false;
form.addEventListener('input', () => showError(''));
form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const username = user.value.trim();
    if (!username || !password.value) return showError('请输入用户名和密码');

    probe.abort();
    showError('');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = '<i class="ph ph-spinner spinning"></i> <span>登录中...</span>';

    const result = await login(username, password.value, { turnstileToken, onResponse: setupChallenge });
    button.removeAttribute('aria-busy');
    if (result.success) return location.replace(getRedirectUrl(result.user));
    resetChallenge();
    button.innerHTML = '<span>登录</span><i class="ph ph-arrow-right"></i>';
    showError(result.error);
});
