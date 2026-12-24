import type { GraphicDescriptor } from '@taktful/schema';
import { expect, expectTypeOf, test } from 'vitest';
// Type-only: these must be exported from the package entry for an element
// of your own and for an animator of your own. A missing export fails tsc.
import type {
  AnimationHandle,
  Animator,
  ControllerOptions,
  AnimatorHost,
  PlanOptions,
  UpdateMode,
} from '../src/index.ts';
import * as entry from '../src/index.ts';
import * as data from '../src/data.ts';

test('the types for an element or animator of your own are exported', () => {
  expectTypeOf<
    Animator<AnimationHandle>['toHandle']
  >().returns.toEqualTypeOf<AnimationHandle>();
  expectTypeOf<
    ControllerOptions<GraphicDescriptor, AnimationHandle>
  >().toHaveProperty('setup');
  expectTypeOf<
    AnimatorHost<GraphicDescriptor, AnimationHandle>
  >().toHaveProperty('measuredPlan');
  expectTypeOf<PlanOptions<{ a: number }>>().toHaveProperty('entries');
  expectTypeOf<UpdateMode>().toEqualTypeOf<'in-place' | 'retake' | null>();
});

test('the data store and the payload checker are exported, for a tool that shows what a graphic will take', () => {
  expect(entry.GraphicData).toBe(data.GraphicData);
  expect(entry.PayloadChecker).toBe(data.PayloadChecker);
});
