import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A still graphic with an image in `mix-blend-mode: multiply` beside text
 * and semi-transparent slabs, which Chromium draws otherwise under an
 * identity transform on the stage (e2e/stage.spec.ts, issue 1, item 26).
 */
export default defineGraphic({
  id: 'blend',
  name: 'Blend',
  description:
    'A still graphic: a flag in mix-blend-mode beside text and semi-transparent slabs.',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: false,
  schema: gdd.object({}),
});
