import { defineGraphic, gdd } from '@taktful/schema';

/**
 * A graphic that lies on purpose, for the conformance suite's own tests:
 * each lie is one a check must catch. See e2e/conformance.spec.ts.
 */
export default defineGraphic({
  id: 'liar',
  name: 'Liar',
  stepCount: 2,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Liar' }) }),
  customActions: [
    { id: 'wave', name: 'Wave', schema: null },
    // Lie: its result's statusMessage is a number (see graphic.ts).
    { id: 'whisper', name: 'Whisper', schema: null },
  ],
  actionDurations: [
    // Lie: the step to step 1 takes 700 ms, declared by the entry without a
    // step. Step 0's own entry keeps it out of the take.
    {
      type: 'playAction',
      duration: 300,
      steps: [{ step: 0, duration: 300 }, { duration: 100 }],
    },
    { type: 'stopAction', duration: 200 },
    // Lie: the wave takes 600 ms.
    { type: 'customAction', customActionId: 'wave', duration: 100 },
    // Unknown: the spec's updateDurations says 100, a lie (a retake, 500).
    { type: 'updateAction', duration: -1 },
  ],
});
