import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { typescriptBlocks } from './readme-fences.mjs';

const good = ['```ts', 'const a = 1;', '```', ''];
const after = (...lines) => typescriptBlocks([...good, ...lines].join('\n'));
const first = { line: 1, code: 'const a = 1;\n' };

for (const label of [
  'js',
  'typescipt',
  'tsx',
  'mts',
  'ts-node',
  'ts{1}',
  'json',
]) {
  test(`a fence labelled ${label} is a problem after a good block`, () => {
    assert.deepEqual(after('```' + label, 'x', '```'), {
      blocks: [first],
      unread: [
        {
          line: 5,
          why: `a fence with the label "${label}"; the allowed ones are ts, typescript, sh`,
        },
      ],
    });
  });
}

for (const [name, fence, close] of [
  ['backtick', '```', '```'],
  ['tilde', '~~~', '~~~'],
  ['list item', '- ```', '  ```'],
]) {
  test(`a ${name} fence without a label is a problem after a good block`, () => {
    assert.deepEqual(after(fence, 'x', close), {
      blocks: [first],
      unread: [
        {
          line: 5,
          why: 'a fence with no label; the allowed ones are ts, typescript, sh',
        },
      ],
    });
  });
}

for (const [open, close] of [
  ['```ts', '```'],
  ['```typescript', '```'],
  ['```TS', '```'],
  ['``` ts title="a.ts"', '```'],
  ['````ts', '````'],
  ['~~~ts', '~~~'],
  ['~~~typescript', '~~~~'],
]) {
  test(`${open} is read`, () => {
    assert.deepEqual(after(open, 'x', '', 'y', close), {
      blocks: [first, { line: 5, code: 'x\n\ny\n' }],
      unread: [],
    });
  });
}

for (const [open, close] of [
  ['```sh', '```'],
  ['~~~sh', '~~~'],
  ['- ```sh', '  ```'],
]) {
  test(`${open} is allowed, not read`, () => {
    assert.deepEqual(after(open, 'npm install', close), {
      blocks: [first],
      unread: [],
    });
  });
}

test('a fence inside a longer one is its text', () => {
  assert.deepEqual(after('````ts', '```js', '```', '~~~', '````'), {
    blocks: [first, { line: 5, code: '```js\n```\n~~~\n' }],
    unread: [],
  });
});

test("an indented block is read without the fence's indentation", () => {
  assert.deepEqual(after('  ```ts', '  if (a) {', '    b();', '  }', '  ```'), {
    blocks: [first, { line: 5, code: 'if (a) {\n  b();\n}\n' }],
    unread: [],
  });
});

for (const [open, close] of [
  ['- ```ts', '  ```'],
  ['1. ```ts', '   ```'],
  ['> ```ts', '> ```'],
]) {
  test(`${open} is a problem: not read there`, () => {
    const { blocks, unread } = after(open, 'x', close);
    assert.deepEqual(blocks, [first]);
    assert.equal(unread.length, 1);
    assert.equal(unread[0].line, 5);
    assert.match(unread[0].why, /does not read a ts example/);
  });
}

test('a fence that is never closed is a problem', () => {
  assert.deepEqual(after('```sh', 'npm install'), {
    blocks: [first],
    unread: [{ line: 5, why: 'the fence is not closed' }],
  });
});

const packages = new URL('../packages/', import.meta.url);
for (const name of readdirSync(packages)) {
  if (!existsSync(new URL(`${name}/package.json`, packages))) continue;
  test(`packages/${name}/README.md has no problem`, () => {
    const readme = readFileSync(new URL(`${name}/README.md`, packages), 'utf8');
    assert.deepEqual(typescriptBlocks(readme).unread, []);
  });
}
