import { escapeHtml } from './common-html.js';
import { renderUiState } from './ui-state.js';

export function bindHistoryActions(container, actions) {
    container.addEventListener('click', event => {
        const element = event.target.closest('[data-action]');
        if (!element || !container.contains(element)) return;
        const { action, email, id } = element.dataset;
        if (action === 'restore-email') actions.restoreEmail(email);
        else if (action === 'toggle-pin') actions.togglePin(id);
        else if (action === 'delete-history') actions.confirmDeleteHistory(id);
    });
}

export function renderHistoryLoading() {
    return renderUiState({ icon: 'ph ph-spinner spinning', title: '加载中...', tone: 'loading', compact: true });
}

export function renderHistoryEmpty() {
    return renderUiState({ icon: 'ph ph-tray', title: '暂无历史记录', tone: 'empty', compact: true });
}

export function renderHistoryItem(item, activeEmail) {
    const safeEmail = escapeHtml(item.email);
    const safeTime = escapeHtml(item.time);
    const count = escapeHtml(item.emailCount ?? 0);
    const pinnedClass = item.pinned ? ' is-pinned' : '';
    const pinLabel = item.pinned ? '取消置顶' : '置顶邮箱';
    return `
        <div class="history-item ${item.email === activeEmail ? 'is-current' : ''}" id="history-${escapeHtml(item.id)}" role="button" tabindex="0" aria-pressed="${item.email === activeEmail}" data-action="restore-email" data-email="${safeEmail}">
            <div class="h-info"><div>${safeEmail}</div><div>${safeTime} • ${count} 封</div></div>
            <div class="h-actions">
                <button class="h-btn" type="button" data-action="toggle-pin" data-id="${escapeHtml(item.id)}" aria-label="${pinLabel}">
                    <i class="ph ph-push-pin pin-icon${pinnedClass}" aria-hidden="true"></i>
                </button>
                <button class="h-btn" type="button" data-action="delete-history" data-id="${escapeHtml(item.id)}" aria-label="删除历史邮箱">
                    <i class="ph-bold ph-trash" aria-hidden="true"></i>
                </button>
            </div>
        </div>
    `;
}
