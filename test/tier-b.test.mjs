/**
 * Tier B adapter — the in-process extension contract.
 *
 * Drives the adapter through a fake ExtensionAPI shaped like Pi's and omp's:
 * `pi.on(event, handler)`, handlers returning `{ block: true, reason }` to stop
 * a tool call. No harness binary is launched — the contract under test is the
 * handler's return value.
 */

process.env.HK_NO_GLOBAL_CONFIG = '1';
process.env.HK_NO_DECISION_LOG = '1';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import piExtension from '../src/tier-b/pi.mjs';
import ompExtension from '../src/tier-b/omp.mjs';
import { CWD, CASES, everyHarness, pi as piPayload } from './payloads.mjs';

/** Minimal stand-in for Pi/omp's ExtensionAPI. */
function fakePi() {
  const handlers = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    /** Invoke every handler for an event, returning the first non-undefined result. */
    emit(event, payload, ctx = { cwd: CWD }) {
      for (const handler of handlers.get(event) ?? []) {
        const result = handler(payload, ctx);
        if (result !== undefined) return result;
      }
      return undefined;
    },
    events: () => [...handlers.keys()],
  };
}

function mount(extension) {
  const api = fakePi();
  extension(api);
  return api;
}

for (const [name, extension] of [['pi', piExtension], ['omp', ompExtension]]) {
  describe(`tier B: ${name}`, () => {
    test('subscribes to the events it needs and nothing else', () => {
      const api = mount(extension);
      assert.deepEqual(api.events().sort(), ['before_agent_start', 'tool_call', 'tool_result']);
    });

    test('appends the read nudge to a shell read result, and only to that', () => {
      const api = mount(extension);
      const ctx = { cwd: '/harness-kit-non-scratch-fixture' };
      const content = [{ type: 'text', text: 'file body' }];
      const read = piPayload('bash', { command: 'sed -n 1,5p src/a.ts' });
      assert.equal(api.emit('tool_call', read, ctx), undefined, 'the call itself is not blocked');
      const patched = api.emit('tool_result', { ...read, content }, ctx);
      assert.deepEqual(patched.content[0], content[0]);
      assert.match(patched.content[1].text, /native read tool/);
      assert.equal(api.emit('tool_result', { ...piPayload('bash', { command: 'npm test' }), content }, ctx), undefined);
      assert.equal(api.emit('tool_result', { ...piPayload('read', { path: 'src/a.ts' }), content }, ctx), undefined);
    });

    test('blocks a secret read', () => {
      const api = mount(extension);
      const result = api.emit('tool_call', piPayload('read', { path: '.env' }));
      assert.equal(result?.block, true);
      assert.match(result.reason, /secrets file/);
    });

    test('allows an ordinary read by returning undefined', () => {
      const api = mount(extension);
      assert.equal(api.emit('tool_call', piPayload('read', { path: 'src/a.ts' })), undefined);
    });

    test('blocks heavy-directory exploration', () => {
      const api = mount(extension);
      assert.equal(api.emit('tool_call', piPayload('bash', { command: 'ls node_modules' }))?.block, true);
    });

    test('hard-blocks shell writes even with UI, without opening a dialog', () => {
      const api = mount(extension);
      const ctx = { cwd: '/harness-kit-non-scratch-fixture', hasUI: true,
        ui: { confirm() { assert.fail('must not open an automatic approval dialog'); } } };
      const result = api.emit('tool_call', piPayload('bash', { command: 'echo x > src/a.ts' }), ctx);
      assert.equal(result?.block, true);
      assert.match(result.reason, /native read tool/);
      assert.match(result.reason, /Only if it cannot accomplish the task, ask the user/);
    });

    test('does not block the build', () => {
      const api = mount(extension);
      assert.equal(api.emit('tool_call', piPayload('bash', { command: 'npm run build' })), undefined);
    });

    test('injects context on before_agent_start', () => {
      const api = mount(extension);
      const result = api.emit('before_agent_start', { prompt: 'hi' });
      if (result) {
        assert.equal(result.message.customType, 'harness-kit');
        assert.equal(typeof result.message.content, 'string');
        assert.match(result.message.content, /Prefer native read\/source-body tools before editing/);
        assert.match(result.message.content, /routine shell inspection is allowed/);
        assert.doesNotMatch(result.message.content, /fileTools|heavyPath|broadGlob/);
      }
    });

    test('fails open on a malformed event', () => {
      const api = mount(extension);
      assert.equal(api.emit('tool_call', { toolName: 'read', input: null }), undefined);
      assert.equal(api.emit('tool_call', {}), undefined);
    });

    test('falls back to ctx.cwd when the event carries none', () => {
      const api = mount(extension);
      const result = api.emit('tool_call', piPayload('glob', { pattern: '**/*.ts', path: '.' }), { cwd: CWD });
      assert.equal(result?.block, true);
    });
  });
}

describe('tier B: matches tier A', () => {
  // Same canonical cases as the core suite, through the extension surface.
  const expectations = {
    readSecret: true, readSafeExample: false,
    listHeavyDir: true, buildCommand: false,
    shellWrite: true, scratchWrite: false,
    shellRead: false, scratchRead: false,
    broadGlob: true, scopedGlob: false,
  };

  for (const [caseName, shouldBlock] of Object.entries(expectations)) {
    test(caseName, () => {
      const api = mount(piExtension);
      const [, payload] = everyHarness(CASES[caseName]).find(([l]) => l === 'pi');
      const result = api.emit('tool_call', payload);
      assert.equal(result?.block === true, shouldBlock);
    });
  }
});
