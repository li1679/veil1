// Keep existing rows, scroll anchoring and focus when a neighbouring item changes.
const snapshots = new WeakMap();

export function syncRows(container, items, keyOf, render) {
    const previous = new Map();
    for (const child of Array.from(container.children)) {
        if (child.dataset.rowKey === undefined) child.remove();
        else previous.set(child.dataset.rowKey, child);
    }
    let next = container.firstElementChild;
    const template = document.createElement('template');
    for (const item of items) {
        const key = String(keyOf(item));
        const html = render(item).trim();
        let row = previous.get(key);
        previous.delete(key);
        if (!row || snapshots.get(row) !== html) {
            template.innerHTML = html;
            const replacement = template.content.firstElementChild;
            const focused = row?.contains(document.activeElement) ? document.activeElement : null;
            replacement.dataset.rowKey = key;
            snapshots.set(replacement, html);
            if (next === row) next = replacement;
            row?.replaceWith(replacement);
            row = replacement;
            if (focused) {
                const match = Array.from(row.querySelectorAll('[data-action]')).find(
                    el => el.dataset.action === focused.dataset.action && el.dataset.mailboxId === focused.dataset.mailboxId
                );
                (match || row).focus({ preventScroll: true });
            }
        }
        if (row !== next) container.insertBefore(row, next);
        next = row.nextElementSibling;
    }
    for (const stale of previous.values()) stale.remove();
}
