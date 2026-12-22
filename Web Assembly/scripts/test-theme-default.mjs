import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [app, theme, importList, shell] = await Promise.all([
  readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../../src/styles/ported/win10-theme.css', import.meta.url), 'utf8'),
  readFile(new URL('../../src/styles/ported/desktop-main.css', import.meta.url), 'utf8'),
  readFile(new URL('../../src/styles.css', import.meta.url), 'utf8'),
]);

assert.match(app, /dark:\s*true/, 'new installs should default to dark');
assert.match(app, /dataset\.theme\s*=\s*settings\.dark\s*\?\s*'dark'\s*:\s*'light'/, 'setting changes should update the root theme');
assert.match(theme, /html\[data-theme="light"\]/, 'light mode should have explicit alternate tokens');
assert.match(theme, /--surface-0:\s*#0c0c0c/i, 'dark palette should use the specified near-black base');
assert.match(theme, /--surface-1:\s*#141414/i, 'dark palette should define the secondary surface');
assert.match(theme, /--surface-2:\s*#1c1c1c/i, 'dark palette should define the standard surface');
assert.match(theme, /--surface-3:\s*#252525/i, 'dark palette should define the elevated surface');
assert.match(theme, /--surface-hover:\s*#303030/i, 'dark palette should define hover surfaces');
assert.match(theme, /#tb \.tb-c[\s\S]*?justify-content:\s*flex-start/, 'taskbar app group should align to the left');
assert.match(theme, /body\[data-tbpos="left"\][\s\S]*?max\(var\(--th\),\s*60px\)/, 'left taskbar workspace offset should use the actual taskbar width');
assert.match(theme, /body\[data-tbpos="right"\][\s\S]*?max\(var\(--th\),\s*60px\)/, 'right taskbar workspace offset should use the actual taskbar width');
assert.match(importList, /win10-theme\.css/, 'Windows 10 theme stylesheet should be loaded by the app');
assert.match(shell, /data-tbpos="left"\]\s+\.windows-layer/, 'left-side taskbar should have a dedicated window workspace');

console.log('PASS test-theme-default: dark default, theme switching, Win10 tokens and side-taskbar offsets');
