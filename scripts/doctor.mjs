#!/usr/bin/env node
/**
 * Phase 0 doctor — read-only.
 *
 * Reports which harnesses are installed, whether each is wired to this checkout,
 * and replays the crash log. Writes nothing, anywhere. Becomes `hk doctor` in
 * Phase 1.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decisionCounts, logDir } from '../src/core/log.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;

function version(bin, args = ['--version']) {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 5000 });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr || '').trim().split('\n')[0] || 'installed';
}

function fileMentionsKit(file) {
  try {
    return fs.readFileSync(file, 'utf8').includes(KIT);
  } catch {
    return false;
  }
}

/**
 * Ask the agent's own package manager, rather than looking for a file.
 *
 * An earlier version checked for a symlink it had itself created in
 * `~/.pi/agent/extensions/`. That directory is scanned, but only for `.ts` and
 * `.js` names, so the linked `.mjs` never loaded — and doctor reported "wired"
 * regardless, because its check was circular. The guardrail was silently absent
 * while every indicator said it was on. Ask the thing that actually decides.
 */
function registeredWith(bin, args, needle) {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000 });
  if (r.error || r.status !== 0) return false;
  return `${r.stdout || ''}${r.stderr || ''}`.includes(needle);
}

const HARNESSES = [
  {
    name: 'Claude Code',
    tier: 'A',
    bin: 'claude',
    wired: () => ['settings.json', 'settings.local.json']
      .some((f) => fileMentionsKit(path.join(HOME, '.claude', f))),
    wiring: '~/.claude/settings.json → hooks.PreToolUse',
  },
  {
    name: 'Codex',
    tier: 'A',
    bin: 'codex',
    wired: () => fileMentionsKit(path.join(HOME, '.codex', 'hooks.json')),
    wiring: '~/.codex/hooks.json → hooks.PreToolUse',
  },
  {
    name: 'Pi',
    tier: 'B',
    bin: 'pi',
    wired: () => registeredWith('pi', ['list'], KIT),
    wiring: 'pi install <kit>',
  },
  {
    name: 'omp',
    tier: 'B',
    bin: 'omp',
    wired: () => registeredWith('omp', ['plugin', 'list'], 'harness-kit'),
    wiring: 'omp install <kit>',
  },
];

console.log(`\n${bold('harness-kit doctor')} ${dim('(phase 0)')}`);
console.log(dim(`kit: ${KIT}\n`));

let installed = 0;
let wired = 0;

for (const h of HARNESSES) {
  const v = version(h.bin);
  if (!v) {
    console.log(`  ${dim('○')} ${h.name.padEnd(12)} ${dim('not installed')}`);
    continue;
  }
  installed++;

  const isWired = h.wired();
  if (isWired) wired++;

  const mark = isWired ? green('●') : yellow('○');
  const state = isWired ? green('wired') : yellow('not wired');
  console.log(`  ${mark} ${h.name.padEnd(12)} ${dim(`tier ${h.tier}`)}  ${v.padEnd(16)} ${state}`);
  if (!isWired) console.log(`    ${dim(h.wiring)}`);
}

console.log(`\n  ${installed} harness(es) installed, ${wired} wired.`);
if (wired === 0) {
  console.log(dim('  Phase 0 is intentionally unwired — run scripts/dev-link.sh when ready.'));
}

// ── Crash log ───────────────────────────────────────────────────────────────

const crashLog = path.join(process.env.HK_LOG_DIR || path.join(KIT, '.local'), 'crash.jsonl');
if (fs.existsSync(crashLog)) {
  const lines = fs.readFileSync(crashLog, 'utf8').trim().split('\n').filter(Boolean);
  console.log(`\n  ${red(`${lines.length} crash(es)`)} in ${path.relative(KIT, crashLog)}:`);
  for (const line of lines.slice(-5)) {
    try {
      const { ts, where, error } = JSON.parse(line);
      console.log(`    ${dim(ts)} ${where}: ${error}`);
    } catch { /* skip unparseable line */ }
  }
} else {
  console.log(`  ${green('no crashes logged')}`);
}

const counts = decisionCounts();
console.log(`\n  Decision observations (retained local buckets in ${path.relative(KIT, logDir()) || '.'}):`);
if (!counts.size) console.log('    none yet — registration is not proof of live interception.');
for (const harness of [...new Set([...counts.keys()].map((key) => key.split('/')[0]))].sort()) {
  const rows = [...counts].filter(([key]) => key.startsWith(harness + '/'));
  const allowed = counts.get(`${harness}/none`) ?? 0;
  const advised = counts.get(`${harness}/readNudge`) ?? 0;
  const blocked = rows.filter(([key]) => !/\/(?:none|readNudge)$/.test(key)).reduce((sum, [, n]) => sum + n, 0);
  const total = allowed + blocked + advised;
  const rules = rows.filter(([key]) => !key.endsWith('/none')).map(([key, n]) => `${key.split('/')[1]}=${n}`).join(', ');
  console.log(`    ${harness.padEnd(13)} ${total} decisions, ${blocked} blocked (${(blocked / total * 100).toFixed(2)}%), ${advised} advised${rules ? ' — ' + rules : ''}`);
}
console.log(dim('    Intervention rate, NOT a false-positive rate. 14-day retention, 1 MiB/day cap; IO failures can undercount.'));
console.log();
