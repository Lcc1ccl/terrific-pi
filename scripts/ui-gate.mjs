// Offline Pi integration gate. Run from the checkout on macOS with pi, tmux and Swift.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { visibleWidth } from '@earendil-works/pi-tui';

const root = process.cwd();
const out = join(root, '.scratch/ui-gate');
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(out, 'pi-'));
const socket = `terrific-gate-${process.pid}`;
const config = join(dir, 'tmux.conf');
writeFileSync(config, 'set -g extended-keys on\nset -g extended-keys-format csi-u\nset -g default-terminal tmux-256color\nset -s set-clipboard off\n');
mkdirSync(join(dir, 'fixtures'));
const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', config, ...args], { encoding: 'utf8' });
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [], focus: [], tableCopy: [], contrast: [] };
const sizes = [[48, 16], [60, 20], [71, 24], [72, 24], [120, 40], [80, 24]];
const missing = ['src/start-date-picker.component.spec.ts', 'src/end-date-picker.component.spec.ts'];
const editDir = 'packages/interface/presentation/lib/compat/';
const editFiles = ['tool-render.ts', 'index.ts'];
const shots = [];

function fixture(path, scenario) {
  const time = Date.now();
  const timestamp = new Date(time).toISOString();
  const entries = [{ type: 'session', id: crypto.randomUUID(), version: 3, timestamp, cwd: dir }];
  const append = entry => entries.push({ id: `e${entries.length}`, parentId: entries.length === 1 ? null : entries.at(-1).id, timestamp, ...entry });
  const message = (role, fields) => append({ type: 'message', message: { role, timestamp: time, ...fields } });
  const custom = (customType, data) => append({ type: 'custom', customType, data });
  const usage = { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const assistant = (content, stopReason = 'stop') => message('assistant', { api: 'openai-responses', provider: 'openai', model: 'gpt-5', content, usage, stopReason });
  const text = text => [{ type: 'text', text }];
  message('user', { content: text('Check date formats · 检查日期格式') });
  assistant(text(Array.from({ length: 60 }, (_, i) => `Line ${100 + i} · history`).join('\n\n')));
  message('user', { content: text('Update the calendar · 调整日期显示') });
  if (scenario === 'phase' || scenario === 'continued') {
    const phase = { goalId: 'gate-goal', index: 1 };
    custom('pi-goal', { goal: { version: 1, id: phase.goalId, status: 'active', objective: '回归测试',
      tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0, createdAt: time, updatedAt: time } });
    const snapshot = { version: 1, phase, title: 'Folderit · 官网发布与长文件名回归测试', status: 'completed', artifacts: [],
      startedAt: time, updatedAt: time, verification: '首轮检查通过',
      steps: ['检查', '更新', '保存', '回归', '验收'].map(text => ({ text, status: 'done' })) };
    custom('process-view-state-v1', { version: 1, viewMode: 'compact', cleared: false, snapshot });
    if (scenario === 'continued') {
      custom('process-view-state-v1', { version: 1, viewMode: 'compact', cleared: false, snapshot: {
        ...snapshot, phase: { ...phase, index: 2 }, title: '暂存架与附件', status: 'blocked', blocker: '确认每个附件上限20MB或50MB', verification: undefined,
        steps: [{ text: '核对暂存架', status: 'done' }, { text: '复测附件', status: 'active' }, { text: '附件投递', status: 'pending' },
          { text: '网站', status: 'pending' }, { text: '独立核验', status: 'pending' }],
      } });
    }
    for (const [name, details] of [['web_research', { sourceCount: 4, tokens: 19827 }], ['aux_summarize', { chunks: 3 }]]) {
      assistant([{ type: 'toolCall', name, id: name, arguments: {} }], 'toolUse');
      message('toolResult', { toolName: name, toolCallId: name, isError: false, details, content: text('Expanded receipt only') });
    }
  } else if (scenario === 'edits') {
    assistant(editFiles.map(file => ({ type: 'toolCall', id: file, name: 'edit', arguments: { path: editDir + file } })), 'toolUse');
    for (const file of editFiles) message('toolResult', { toolName: 'edit', toolCallId: file, isError: true,
      content: text(`Could not find the exact text in ${editDir}${file}. The old text must match exactly including all whitespace and newlines.`) });
  } else if (scenario === 'normal') {
    const calls = [['grep', { path: 'src', pattern: 'formatDate' }], ['read', { path: 'src/clock.ts' }], ['read', { path: 'src/calendar.ts' }], ['ls', { path: 'test' }], ['read', { path: 'src/旧版/date.ts' }], ['edit', { path: 'src/clock.ts' }]];
    assistant(calls.map(([name, args], i) => ({ type: 'toolCall', id: `t${i}`, name, arguments: args })), 'toolUse');
    calls.forEach(([toolName], i) => message('toolResult', { toolName, toolCallId: `t${i}`, isError: i === 4, content: text(i === 4 ? 'ENOENT' : `result-${i}`) }));
    custom('presentation-artifact-state-v2', { version: 2, receiptId: 'r', requestId: 'req', revision: 1, anchorToolCallId: 't5',
      files: Array.from({ length: 28 }, (_, i) => ({ path: i ? `src/${'区域/'.repeat(3)}calendar-${i}.ts` : 'src/clock.ts', operation: 'modified', additions: 2, deletions: 1, sources: ['edit'], preExisting: i === 0 })),
      successfulWrites: 1, failedWrites: 0, gitReconciled: true, startedAt: time, revisedAt: time });
    const snapshot = { version: 1, title: 'Date format', status: 'blocked',
      blocker: '请选择日期格式', verification: '12 tests passed', artifacts: [], startedAt: time, updatedAt: time,
      steps: [{ text: 'Inspect', status: 'done' }, { text: 'Choose format', status: 'active' }, { text: 'Check locale', status: 'pending' }] };
    assistant([{ type: 'toolCall', id: 'check', name: 'process_update', arguments: snapshot }], 'toolUse');
    custom('process-view-state-v1', { version: 1, viewMode: 'compact', cleared: false, snapshot });
    message('toolResult', { toolName: 'process_update', toolCallId: 'check', isError: false, content: text('Taskboard state updated'), details: snapshot });
  } else {
    assistant(missing.map((path, i) => ({ type: 'toolCall', id: `missing-${i}`, name: 'read', arguments: { path } })), 'toolUse');
    missing.forEach((path, i) => message('toolResult', { toolName: 'read', toolCallId: `missing-${i}`, isError: true, content: text(`ENOENT: no such file or directory, open '${join(dir, path)}'`) }));
  }
  assistant(text(scenario === 'empty' ? '| File | Result |\n| --- | --- |\n| date.ts | 区域日期格式 |\n\nCalendar ready for review.' : 'Calendar ready for review.'));
  writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
}

async function check(theme, scenario, mode) {
  const empty = scenario === 'empty';
  const path = join(dir, 'fixtures', `${mode}-${theme}-${scenario}.jsonl`);
  fixture(path, scenario);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ tuiMode: mode, theme, quietStartup: true }));
  writeFileSync(join(dir, 'terrific.json'), JSON.stringify({ appearance: { enabled: true, settingsLanguage: 'en', header: false, editor: true } }));
  writeFileSync(join(dir, 'statusline.json'), JSON.stringify({ iconMode: 'plain' }));
  const extensions = ['statusline', 'appearance', 'taskboard', 'presentation'].flatMap(name => ['-e', join(root, `packages/interface/${name}/extensions/${name}.ts`)]);
  if (scenario === 'phase' && process.env.PI_GATE_GOAL) extensions.push('-e', process.env.PI_GATE_GOAL);
  extensions.push('-e', join(root, 'packages/runtime/auxiliary/extensions/auxiliary.ts'));
  tmux('new-session', '-d', '-s', 'gate', '-c', dir, '-x', '80', '-y', '24', 'env', `PI_CODING_AGENT_DIR=${dir}`, 'COLORTERM=truecolor', 'OPENAI_API_KEY=offline-fixture', 'pi', '--offline', '--no-approve', '--no-context-files', '--no-mcp', '--no-skills', '--no-extensions', ...extensions, '--session', path);
  const screen = () => tmux('capture-pane', '-pt', 'gate');
  const key = (...keys) => tmux('send-keys', '-t', 'gate', ...keys);
  const wait = async (pattern, absent = false) => {
    for (let i = 0; i < 100; i++) {
      const text = screen();
      if (pattern.test(text) !== absent) return text;
      await delay(75);
    }
    throw Error(`Expected ${absent ? 'no ' : ''}${pattern}\n${screen()}`);
  };
  const shot = (view, width = 80, height = 24, focus = 'active') => shots.push({
    theme, width, height, view, label: `${theme} / ${mode} / ${view} / ${width}x${height} / ${focus}`,
    rows: tmux('capture-pane', '-ept', 'gate:0').trimEnd().split('\n'),
  });
  const click = marker => {
    const index = screen().split('\n').findIndex(row => row.includes(marker));
    assert.ok(index >= 0, screen());
    const press = `\x1b[<0;5;${index + 1}`;
    key('-H', ...[...Buffer.from(`${press}M${press}m`)].map(n => n.toString(16)));
  };
  const checkFocus = view => {
    shot(view);
    if (mode !== 'fullscreen') return;
    const active = () => tmux('display-message', '-pt', 'gate:0', '#{window_active}').trim();
    assert.equal(active(), '1');
    tmux('new-window', '-t', 'gate:1', '-c', dir, '-n', 'background', 'sh', '-c', 'read line');
    assert.equal(active(), '0');
    shot(view, 80, 24, 'inactive');
    tmux('select-window', '-t', 'gate:0');
    tmux('kill-window', '-t', 'gate:1');
    assert.equal(active(), '1');
    report.focus.push({ theme, view, window: 'active -> inactive -> active' });
  };
  const foldedDecision = /▸ Date format · 步骤 2\/3 *\n +请选择日期格式/;
  const checkSizes = async view => {
    for (const [width, height] of sizes) {
      tmux('resize-window', '-t', 'gate', '-x', String(width), '-y', String(height));
      await delay(180);
      const pane = await wait(view === 'review' ? /╭ Changes.*╮[^]*╰─+╯/ : foldedDecision);
      const rows = pane.trimEnd().split('\n');
      assert.ok(rows.length <= height && rows.every(row => visibleWidth(row) <= width), pane);
      if (view === 'review') {
        assert.match(pane, /╭ Changes.*╮[^]*╰─+╯/);
        assert.match(pane, /Reported: 12 tests passed/);
      } else {
        assert.doesNotMatch(pane, /! Blocked|Need: 请选择日期格式|Latest tool finished/);
        assert.equal(pane.split('请选择日期格式').length - 1, 1, pane);
        assert.match(pane, /Read failed.*date.ts.*ENOENT/);
        assert.match(pane, /Calendar ready for review/);
        const summary = /Search formatDate.*Read 2 files/;
        if (height === 16 && mode === 'fullscreen') {
          key('PageUp');
          const history = await wait(summary);
          assert.match(history, /src\/clock.ts.*src\/calendar.ts/);
          key('PageDown');
          await wait(/Calendar ready for review/);
          await wait(/Jump to latest/, true);
        } else if (height === 16) {
          assert.match(tmux('capture-pane', '-pt', 'gate', '-S', '-40'), summary);
        } else assert.match(pane, summary);
      }
      if (width === 48 && mode === 'fullscreen') shot(view, width, height);
      report.cases.push({ theme, mode, view, width, height });
    }
  };
  try {
    await wait(/Calendar ready for review/);
    await delay(200);
    if (scenario === 'phase' || scenario === 'continued') {
      const first = scenario === 'phase';
      const reason = first ? /目标继续/ : /确认每个附件上限20MB或50MB/;
      const initial = await wait(reason);
      assert.match(initial, /联网研究.*4 来源.*19.8k/);
      assert.match(initial, /摘要.*3 分块/);
      assert.doesNotMatch(initial, /Expanded receipt only|unknown|✓ Done/);
      checkFocus(scenario);
      for (const width of [28, 32, 40, 48, 60, 72, 80, 120]) for (const height of [14, 24]) {
        tmux('resize-window', '-t', 'gate', '-x', String(width), '-y', String(height));
        await delay(180);
        const folded = await wait(reason);
        if (first) assert.match(folded, /▸ Folderit.* · 阶段 ?1 · (?:步骤 )?5\/5/);
        else if (width === 28) assert.match(folded, /▸ 暂存架与附件 · 阶段2 · 2\/5/);
        else assert.match(folded, /▸ 暂存架与附件 · 阶段 2 · (?:步骤 )?2\/5/);
        assert.doesNotMatch(folded, /NaN/);
        assert.doesNotMatch(folded, /✓ Done/);
        if (width <= 32 && height === 14 && !first) shot('continued-folded', width, height);
        if (mode === 'fullscreen') {
          click('▸');
          await wait(/▾/);
          const expanded = await wait(first ? /✓ 验收/ : /复测附件/);
          const rows = expanded.trimEnd().split('\n');
          assert.ok(rows.length <= height && rows.every(row => visibleWidth(row) <= width), expanded);
          assert.match(expanded, reason);
          if (width < 48 || height === 14) assert.doesNotMatch(expanded, /▾ Taskboard/);
          if (width <= 32 && height === 14 && !first) {
            assert.match(expanded, /\/taskboard inspect/);
            shot('continued-more', width, height);
          }
          if (width === 40 && height === 14 || width === 32 && height === 24) shot(scenario + '-open', width, height);
          click('▾');
          await wait(/▸/);
          key('focus-ok');
          await wait(/focus-ok/);
          key('C-u');
          await wait(/focus-ok/, true);
        }
        report.cases.push({ theme, mode, view: scenario, width, height, click: mode === 'fullscreen' });
      }
      key('/taskboard full', 'Enter');
      await wait(/▾ Taskboard/);
      key('/taskboard compact', 'Enter');
      await wait(/▸/);
      await wait(/▾ Taskboard/, true);
      if (first && process.env.PI_GATE_GOAL) {
        key('/goal pause', 'Enter');
        await wait(/目标已暂停/);
        key('/goal clear', 'Enter');
        await wait(/目标已暂停/, true);
        assert.doesNotMatch(screen(), /目标继续/);
        report.idleGoal = [...(report.idleGoal ?? []), theme];
      }
      return;
    }
    if (scenario === 'edits') {
      tmux('resize-window', '-t', 'gate', '-x', '48', '-y', '24');
      const pane = await wait(/✗ Edit: tool-render\.ts/);
      for (const file of editFiles) assert.ok(pane.includes(`✗ Edit: ${file}`), pane);
      assert.equal(pane.split(editDir).length - 1, 2, pane);
      assert.equal(pane.match(/Could not find the exact text/g)?.length, 2, pane);
      shot('edits', 48, 24);
      return;
    }
    if (empty) {
      // Select a real table row into the private tmux server's buffer, not the system clipboard.
      const rows = screen().split('\n');
      const index = rows.findIndex(row => row.includes('区域日期格式'));
      assert.ok(index > 0 && rows[index].includes('date.ts'), screen());
      tmux('copy-mode', '-t', 'gate');
      key('-X', 'top-line');
      key('-N', String(index), '-X', 'cursor-down');
      key('-X', 'copy-line');
      const copied = tmux('show-buffer');
      assert.equal(copied.trim(), rows[index].trim());
      key('-X', 'cancel');
      report.tableCopy.push({ theme, copied: copied.trim() });
      tmux('resize-window', '-t', 'gate', '-x', '48', '-y', '20');
      await delay(200);
      const failed = await wait(/src\/end-date-picker.component.spec.ts/);
      for (const path of missing) assert.ok(failed.includes(path), failed);
      assert.equal(failed.match(/Read failed/g)?.length, 2);
      shot('failures', 48, 20);
      tmux('resize-window', '-t', 'gate', '-x', '80', '-y', '24');
      await delay(200);
    }
    if (!empty) {
      assert.match(screen(), /formatDate.*2 files.*test/);
      assert.match(screen(), /Read failed.*date.ts/);
      assert.match(screen(), foldedDecision);
      assert.match(screen(), /\/changes/);
      checkFocus('transcript');
      await checkSizes('transcript');
      key('C-o');
      await wait(/Tool output: expanded/);
      if (mode === 'fullscreen') {
        key('PageUp');
        let expanded = await wait(/result-3/);
        if (!expanded.includes('result-1')) {
          key('PageUp');
          expanded += await wait(/result-1/);
          key('PageDown');
          await wait(/result-3/);
        }
        assert.match(expanded, /result-1/);
        key('PageDown');
        await wait(/Calendar ready/);
      } else assert.match(tmux('capture-pane', '-pt', 'gate', '-S', '-100'), /result-1[^]*result-3/);
      key('C-o');
      await wait(/formatDate.*2 files/);
    }
    key('/changes', 'Enter');
    await wait(empty ? /No file receipt/ : /pre-existing edits/);
    checkFocus(empty ? 'empty' : 'review');
    key('not-editor');
    await delay(120);
    assert.doesNotMatch(screen(), /not-editor/);
    if (!empty) {
      await checkSizes('review');
      key('PageDown');
      await wait(/calendar-27.ts/);
      key('PageUp');
      await wait(/pre-existing edits/);
    }
    key('Escape');
    await wait(/╭ Changes/, true);
    key('focus-test');
    await wait(/focus-test/);
    assert.doesNotMatch(screen(), /not-editor/);
    key('C-u');
    if (mode === 'fullscreen' && !empty) {
      key('PageUp');
      await wait(/Jump to latest/);
      const history = screen().match(/Line 1\d\d/g);
      assert.ok(history?.length > 2, screen());
      click('▸');
      await wait(/Taskboard.*Blocked/);
      // A taller HUD hides the upper rows, but must not leave the history viewport.
      const expanded = screen();
      assert.ok(history.some(marker => expanded.includes(marker)), `${history}\n${expanded}`);
      assert.doesNotMatch(screen(), /Calendar ready/);
      click('▾');
      await wait(foldedDecision);
      await wait(/Taskboard.*Blocked/, true);
      assert.deepEqual(screen().match(/Line 1\d\d/g), history);
      key('PageDown');
      await wait(/Calendar ready/);
    }
  } finally { tmux('kill-session', '-t', 'gate'); }
}

for (const theme of ['dark', 'light']) {
  await check(theme, 'phase', 'fullscreen');
  await check(theme, 'continued', 'fullscreen');
  await check(theme, 'normal', 'fullscreen');
  await check(theme, 'empty', 'fullscreen');
  await check(theme, 'edits', 'fullscreen');
}
await check('dark', 'continued', 'regular');
await check('dark', 'normal', 'regular');
// tmux supplies the composited terminal cells, including the truecolor SGR runs.
function luminance(rgb) {
  const [r, g, b] = rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return r * .2126 + g * .7152 + b * .0722;
}
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function decode(shot) {
  const dark = shot.theme === 'dark';
  const ink = dark ? [229, 229, 231] : [0, 0, 0];
  const paper = dark ? [0, 0, 0] : [255, 255, 255];
  let fg = ink, bg = paper, bold = false;
  let minimum = Infinity, marker = Infinity;
  assert.ok(shot.rows.length <= shot.height);
  const rows = shot.rows.map(row => {
    const text = stripVTControlCharacters(row);
    const review = text.indexOf('│ ');
    const isReview = shot.view === 'review' || shot.view === 'empty';
    const runs = [];
    let x = 0;
    for (const [, escape, part] of row.matchAll(/\x1b\[([0-9;]*)m|([^\x1b]+)/g)) {
      if (escape !== undefined) {
        const codes = escape.split(';').map(Number);
        for (let j = 0; j < codes.length; j++) {
          const n = codes[j];
          if (n === 0) { fg = ink; bg = paper; bold = false; }
          if (n === 1 || n === 22) bold = n === 1;
          if (n === 39) fg = ink;
          if (n === 49) bg = paper;
          if (n === 38 || n === 48) {
            assert.equal(codes[j + 1], 2, 'truecolor required');
            const rgb = codes.slice(j + 2, j + 5);
            if (n === 38) fg = rgb; else bg = rgb;
            j += 4;
          }
        }
        continue;
      }
      const measure = /^(phase|continued)/.test(shot.view) ? /▸|▾|联网研究|摘要|附件|本阶段|目标继续|首轮检查|✓ |○ |● |taskboard inspect/.test(text) :
        isReview ? (review >= 0 && x > review && x < shot.width - 2 && text.includes(' │')) :
        /Search formatDate|src\/clock.ts · src|Read failed|date-picker|▸ Date format|请选择日期格式|Files 28 changed|✗ Edit:|Could not find the exact text/.test(text);
      const a = luminance(fg), b = luminance(bg);
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      if (measure && /[\p{L}\d]/u.test(part)) minimum = Math.min(minimum, ratio);
      if (measure && /[•✗◆!▸▾✓]/u.test(part)) marker = Math.min(marker, ratio);
      for (const { segment } of graphemes.segment(part)) {
        const width = visibleWidth(segment);
        runs.push({ x, width, part: segment, fg, bg, bold });
        x += width;
      }
    }
    assert.ok(x <= shot.width, `${shot.label}: ${x} columns: ${text}`);
    return runs;
  });
  assert.ok(Number.isFinite(minimum) && minimum >= 4.5, `${shot.label}: ${minimum}`);
  if (shot.view === 'transcript' || shot.view === 'failures' || shot.view === 'edits') assert.ok(Number.isFinite(marker) && marker >= 3, `${shot.label}: ${marker}`);
  report.contrast.push({ state: shot.label, minRatio: Number(minimum.toFixed(2)), ...(Number.isFinite(marker) ? { marker: Number(marker.toFixed(2)) } : {}) });
  return { label: shot.label, rows, paper, width: shot.width, height: shot.height };
}
const cells = shots.map(decode);
execFileSync('swift', ['scripts/ui-sheet.swift', join(out, 'ui-contact-sheet.png')], { input: JSON.stringify(cells) });
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(`${report.cases.length} viewports; ${shots.length} frames; contrast`, report.contrast);
