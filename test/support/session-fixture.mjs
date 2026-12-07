import fs from 'node:fs';
import path from 'node:path';

export function writeSessionFixture(root) {
  for (const dir of ['src', 'docs', 'tests', '.intlas']) {
    fs.mkdirSync(path.join(root, dir), {recursive: true});
  }
  const write = (file, content) => fs.writeFileSync(path.join(root, file), content);
  write('src/session.ts', [
    'type Session = { rewarded: boolean };',
    'export function completeSession(session: Session) { return session.rewarded ? 0 : 100; }',
    ''
  ].join('\n'));
  write('src/profile.ts', "import { completeSession } from './session.js';\nexport const reward = completeSession;\n");
  write('docs/product.md', 'A completed session earns its reward only once.\n');
  write('tests/session.test.mjs', [
    "import assert from 'node:assert/strict';",
    "import { completeSession } from '../src/session.ts';",
    'assert.equal(completeSession({ rewarded: false }), 100);',
    'assert.equal(completeSession({ rewarded: true }), 0);',
    ''
  ].join('\n'));

  const source = 'src/session.ts#completeSession';
  const manifest = {
    schemaVersion: 1,
    name: 'Session fixture',
    features: [{
      id: 'sessions', title: 'Sessions',
      goals: ['Reward completion', 'Prevent duplicate rewards'],
      behavior: ['Complete a session'],
      architecture: ['The profile imports the session operation'],
      code: [source],
      patterns: [{title: 'Pure function', description: 'Compute the reward from the session', refs: [source]}],
      style: [{title: 'Naming', description: 'Use a verb for the operation', refs: [source]}]
    }],
    rules: [{
      id: 'reward-once', title: 'Reward once', statement: 'A completed session earns its reward only once.',
      featureIds: ['sessions'], sources: ['docs/product.md'], code: [source], checkIds: ['session-tests']
    }],
    checks: [{
      id: 'session-tests', title: 'Check the reward',
      command: ['node', '--test', 'tests/session.test.mjs'], refs: ['tests/session.test.mjs', 'src/session.ts']
    }]
  };
  write('.intlas/project.json', JSON.stringify(manifest));
}
