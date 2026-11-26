import type { GraphicDescriptor } from '@taktful/schema';
import { expectTypeOf, test } from 'vitest';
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
