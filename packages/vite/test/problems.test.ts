import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineGraphic, gdd, Type } from '@taktful/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { graphicProblems, graphicWarnings } from '../src/problems.ts';

const valid = defineGraphic({
  id: 'card',
  name: 'Card',
  schema: gdd.object({ title: gdd.singleLine({ default: 'Hello' }) }),
  customActions: [
    {
      id: 'flash',
      name: 'Flash',
      schema: Type.Object({ times: Type.Integer({ default: 2 }) }),
    },
  ],
});

describe('graphicProblems', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'taktful-problems-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is empty for a graphic the build accepts, thumbnails included', () => {
    copyFileSync(
      new URL('./fixtures/size.png', import.meta.url),
      join(dir, 'thumbnail.png')
    );
    expect(graphicProblems(valid, dir)).toEqual([]);
  });

  it('lists every problem, not only the first', () => {
    const broken = defineGraphic({
      id: 'card',
      name: 'Card',
      // A version is a string in the manifest.
      version: 2 as unknown as string,
      schema: gdd.object({
        title: gdd.singleLine({ default: 'x', minLength: 3 }),
        code: Type.Optional(Type.String({ pattern: '\\p{Foo}' })),
      }),
      customActions: [
        {
          id: 'flash',
          name: 'Flash',
          schema: Type.Object({
            times: Type.Integer({ default: 0, minimum: 1 }),
          }),
        },
      ],
    });
    writeFileSync(join(dir, 'thumbnail.svg'), '<svg/>');
    const problems = graphicProblems(broken, dir);
    expect(problems).toEqual([
      expect.stringMatching(/^the defaults do not match the schema: title/),
      expect.stringMatching(
        /^the payload defaults of action "flash" do not match its schema: payload\.times/
      ),
      expect.stringMatching(
        /^patterns that do not compile \(with the u flag, as Ajv\): .*code/
      ),
      expect.stringMatching(
        /^thumbnail\.svg: a thumbnail is PNG, JPEG, GIF or WebP/
      ),
      expect.stringMatching(/^card\.ograf\.json: \/version must be string/),
    ]);
  });

  it('reports a required nested field a root default of {} leaves out as it does without one', () => {
    const graphic = (options: { default?: object }) =>
      defineGraphic({
        id: 'card',
        name: 'Card',
        schema: gdd.object(
          { team: gdd.object({ code: gdd.string({ minLength: 1 }) }) },
          options
        ),
      });
    const problem =
      'the defaults do not match the schema: team.code must be at least 1 characters';
    expect(graphicProblems(graphic({}), dir)).toEqual([problem]);
    expect(graphicProblems(graphic({ default: {} }), dir)).toEqual([problem]);
  });

  it('names the fields of an anyOf the defaults leave out, at the data and a payload', () => {
    const nameOrTitle = gdd.object(
      {
        name: Type.Optional(gdd.singleLine()),
        title: Type.Optional(gdd.singleLine()),
      },
      { anyOf: [{ required: ['name'] }, { required: ['title'] }] }
    );
    const graphic = defineGraphic({
      id: 'card',
      name: 'Card',
      schema: nameOrTitle,
      customActions: [{ id: 'set', name: 'Set', schema: nameOrTitle }],
    });
    expect(graphicProblems(graphic, dir)).toEqual([
      'the defaults do not match the schema: data needs name or title',
      'the payload defaults of action "set" do not match its schema: payload needs name or title',
    ]);
  });

  it('refuses examples their schema refuses, at the data and a payload, and takes good ones', () => {
    const graphic = (row: object, times: unknown) =>
      defineGraphic({
        id: 'card',
        name: 'Card',
        schema: gdd.object({
          rows: Type.Optional(
            gdd.list(gdd.object({ name: gdd.singleLine() }), {
              examples: [[row as { name: string }]],
            })
          ),
        }),
        customActions: [
          {
            id: 'flash',
            name: 'Flash',
            schema: gdd.object({
              times: gdd.integer({ default: 1, examples: [times as number] }),
            }),
          },
        ],
      });
    const whole = (example: { times: number }) =>
      defineGraphic({
        id: 'card',
        name: 'Card',
        schema: gdd.object({ times: gdd.integer() }, { examples: [example] }),
      });
    expect(graphicProblems(whole({ times: 2 }), dir)).toEqual([]);
    expect(graphicProblems(whole({ times: 0.5 }), dir)).toEqual([
      'examples their schema refuses: schema.examples[0].times must be integer',
    ]);
    // The official schema takes `examples` in the manifest.
    expect(graphicProblems(graphic({ name: 'A' }, 2), dir)).toEqual([]);
    expect(graphicProblems(graphic({ title: 'A' }, 'x'), dir)).toEqual([
      'examples their schema refuses: schema.properties.rows.examples[0][0].name is required; ' +
        'customActions "flash".properties.times.examples[0] must be integer',
    ]);
  });

  it('checks the manifest with the thumbnails it would list', () => {
    copyFileSync(
      new URL('./fixtures/size.jpg', import.meta.url),
      join(dir, 'thumbnail.png')
    );
    expect(graphicProblems(valid, dir)).toEqual([
      'thumbnail.png: a JPEG image named .png',
    ]);
  });
});

describe('a descriptor written by hand with a part missing', () => {
  it('has a problem for the check that throws, after those found before it', () => {
    const bare = {
      id: 'bare',
      schema: { type: 'object', properties: { n: { type: 'x' } } },
    } as unknown as typeof valid;
    const refused = {
      id: 'bare',
      schema: {
        type: 'object',
        properties: { n: { type: 'string', default: 1 } },
      },
    } as unknown as typeof valid;
    expect(graphicProblems(bare, tmpdir()).at(-1)).toMatch(
      /^the checks stopped: /
    );
    expect(graphicProblems(refused, tmpdir())).toEqual([
      expect.stringMatching(/^the defaults do not match the schema: n/),
      expect.stringMatching(/^the checks stopped: /),
    ]);
    expect(graphicWarnings(bare)).toEqual([]);
  });
});

describe('graphicWarnings', () => {
  it('is empty for a graphic whose schemas the checker applies in full', () => {
    expect(graphicWarnings(valid)).toEqual([]);
  });

  it('names the ignored keywords in the data and the payloads', () => {
    const graphic = defineGraphic({
      id: 'card',
      name: 'Card',
      schema: gdd.object({
        tags: Type.Array(Type.String(), { contains: { const: 'news' } }),
      }),
      customActions: [
        {
          id: 'flash',
          name: 'Flash',
          schema: Type.Object({
            x: Type.Unsafe<string>({ not: { type: 'null' } }),
          }),
        },
      ],
    });
    expect(graphicWarnings(graphic)).toEqual([
      'the checker ignores schema.properties.tags.contains, customActions "flash".properties.x.not: data they refuse is accepted on air',
    ]);
  });
});
