import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEmailDetail } from '../public/js/api-mappers.js';
import { formatExpiry } from '../public/js/common-time.js';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');

test('original blue palette, aurora sign-in, local icons and readable addresses are present', () => {
  const tokens = read('css/app/tokens.css');
  assert.match(tokens, /--accent-blue:\s*#007AFF;/);
  assert.match(tokens, /--system-green:\s*#34C759;/);
  assert.match(tokens, /--system-red:\s*#FF3B30;/);
  assert.match(read('css/app/base.css'), /:focus-visible/);
  assert.match(read('login.html'), /id="aurora-canvas"[\s\S]*class="card-3d login-card"/);
  assert.match(read('js/login.js'), /startAurora\(\);[\s\S]*initCard3D\('loginCard'\)/);
  assert.match(read('css/icons/regular.css'), /Phosphor\.woff2/);
  assert.match(read('css/icons/bold.css'), /Phosphor-Bold\.woff2/);
  assert.match(read('css/app/shell.css'), /\.current-email\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

test('message detail uses the whole body; the preview is only a fallback', () => {
  assert.equal(mapEmailDetail({ preview: 'first', content: 'first and last' }).text, 'first and last');
  assert.equal(mapEmailDetail({ preview: 'first' }).text, 'first');
});

test('bulk expiry follows the viewer time zone for UTC D1 values', () => {
  const timestamp = '2026-12-30 12:02:53';
  const utc = new Date('2026-12-30T12:02:53Z');
  assert.equal(formatExpiry(timestamp), utc.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }));
});
