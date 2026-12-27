# @taktful/schema

Describes an OGraf graphic in TypeScript: its manifest, and the schema of its data with GDD types for the form an operator fills in. The data's TypeScript type comes from the schema. `@taktful/schema/validate` checks a manifest against OGraf's JSON schema.

A project on [`taktful`](https://www.npmjs.com/package/taktful) gets it as `taktful/schema`.

## Install

```sh
npm install @taktful/schema
```

## Example

```ts
// manifest.ts
import { defineGraphic, gdd, type DataOf } from '@taktful/schema';

const textBox = defineGraphic({
  id: 'text-box',
  name: 'Text box',
  stepCount: 1,
  schema: gdd.object({
    text: gdd.singleLine({ label: 'Text', default: 'Hello' }),
    color: gdd.colorRRGGBB({ label: 'Accent', default: '#2dd17d' }),
  }),
});

export default textBox;
export type Data = DataOf<typeof textBox>; // { text: string; color: string }
```

## Docs

- [The manifest](https://taktful.github.io/taktful/#/manifest)
