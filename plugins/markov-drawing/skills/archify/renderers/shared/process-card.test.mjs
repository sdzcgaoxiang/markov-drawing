import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as validators from './generated-validators.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = [
  ['architecture', 'web-app', 'components'],
  ['workflow', 'agent-tool-call', 'nodes'],
  ['sequence', 'cache-miss-request', 'participants'],
  ['dataflow', 'product-analytics', 'nodes'],
  ['lifecycle', 'deployment-release', 'states'],
];
const card = {
  signature: 'compute(input)',
  inputs: ['input'],
  steps: ['Read the input', 'Compute the value'],
  branches: ['On empty input, return zero'],
  outputs: ['value'],
  observation: { run: 'sample 1', result: 'value = 3', source: 'sample.log:4' },
};
const example = (type, name) => JSON.parse(readFileSync(path.join(root, 'examples', name + '.' + type + '.json'), 'utf8'));

for (const [type, name, collection] of fixtures) {
  test(type + ' accepts a process card alongside existing node prose', () => {
    const diagram = example(type, name);
    const node = diagram[collection][0];
    node.explanation = 'Existing prose';
    assert.equal(validators[type](diagram), true);
    node.process = card;
    assert.equal(validators[type](diagram), true);
    node.process = { steps: ['run'], outputs: ['result'] };
    assert.equal(validators[type](diagram), true);
  });
}

test('reject incomplete, empty, or oversized process and observation fields', () => {
  const diagram = example('workflow', 'agent-tool-call');
  for (const invalid of [
    { ...card, steps: undefined }, { ...card, outputs: undefined },
    { ...card, steps: [] }, { ...card, outputs: [] }, { ...card, steps: ['  '] },
    { ...card, signature: 'x'.repeat(1201) }, { ...card, steps: Array(17).fill('x') },
    { ...card, observation: { run: 'run 1', result: '1' } },
    { ...card, observation: { run: ' ', result: 'result', source: 'log' } },
    { ...card, observations: [] },
  ]) {
    diagram.nodes[0].process = invalid;
    assert.equal(validators.workflow(diagram), false, JSON.stringify(invalid));
  }
});

for (const [type, name, collection] of fixtures) {
  test(type + ' HTML round-trips process text and omits absent data', (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'archify-process-test-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const diagram = example(type, name);
    const candidate = path.join(dir, 'input.json');
    const output = path.join(dir, 'view.html');
    function render() {
      writeFileSync(candidate, JSON.stringify(diagram));
      execFileSync(process.execPath, [path.join(root, 'bin', 'archify.mjs'), 'render', type, candidate, output]);
      return readFileSync(output, 'utf8');
    }
    const processScript = /<script id="archify-process-data" type="application\/json">([\s\S]*?)<\/script>/;
    assert.doesNotMatch(render(), processScript);
    const node = diagram[collection][0];
    node.process = { ...card, signature: '</script> & $& <sample>' };
    node.explanation = 'Existing prose';
    const html = render();
    const embedded = html.match(processScript);
    assert.ok(embedded);
    assert.doesNotMatch(embedded[1], /[<>&]/);
    assert.deepEqual(JSON.parse(embedded[1]), { [node.id]: node.process });
    assert.ok(html.includes('id="archify-explanations-data"'));
  });
}
