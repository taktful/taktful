import { describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawFailure,
  drawTarget,
  fromTo,
  set,
  to,
  type Playback,
} from '../src/index.ts';
import { settleIndexSwitch } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';

// Issue 1, item 198: a command first settles the playbacks that ended by
// its time, and a settlement calls the clock's timer cancellation at once.
// A reset or a dispose run from there is handled as one from an `after` in
// the command's drain: on a playback the reset cut off, a control does
// nothing more; once the player is disposed, a command that has not yet
// acted throws. A reset whose own settlement of a playback it cut runs a
// reset or a dispose stops there; a frame disposed in its write sends no
// 'frame' event.

/** Lets the queued deliveries and the `.then`s on them run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

const COMMANDS = [
  'cancel B',
  'finish B',
  'release B',
  'reset',
  'reset, cutting B',
  'play D',
  'update',
  'frame',
] as const;
const NESTED = ['reset at 50', 'reset at 120', 'reset', 'dispose'] as const;

/**
 * A plays 0→100, B 0→1000 and C 0→2000; the clock moves to 150 with no
 * timer run, and `command` runs there. The clock's cancellation of A's
 * timer (B's for 'reset, cutting B') runs `nested`. Returns what happens,
 * in order: the command, every settlement, draw and frame event, each
 * playback's state and end, and an `after` on A.
 */
async function nestedRun(
  command: (typeof COMMANDS)[number],
  nested: (typeof NESTED)[number],
  played: [string, Playback][] = []
): Promise<string[]> {
  const clock = new FakeClock();
  const timeout = clock.timeout.bind(clock);
  let hookAt: number | null = null;
  const out: string[] = [];
  let player!: ReturnType<typeof createPlayer>;
  clock.timeout = (at, cb) => {
    const cancel = timeout(at, cb);
    return () => {
      if (hookAt === at) {
        hookAt = null;
        out.push(`${nested} from the cancellation of the timer at ${at}`);
        try {
          if (nested === 'reset at 50') player.reset({ at: 50 });
          else if (nested === 'reset at 120') player.reset({ at: 120 });
          else if (nested === 'reset') player.reset();
          else player.dispose();
        } catch (e) {
          out.push(`  it throws ${String(e)}`);
        }
      }
      cancel();
    };
  };
  player = createPlayer({ clock, draw: (t) => out.push(`draw ${t}`) });
  player.on('frame', (f) => out.push(`frame ${f.time}`));
  player.on('error', (e) => out.push(`error ${String(e)}`));
  const box = { x: 0, y: 0, z: 0, w: 0 };
  const play = (name: string, anim: Parameters<typeof player.play>[0]) => {
    const pb = player.play(anim);
    played.push([name, pb]);
    void pb.finished.then(({ outcome }) => out.push(`${name} ${outcome}`));
    return pb;
  };
  const a = play('A', to(box, { x: 1, duration: 100 }));
  const b = play('B', to(box, { y: 1, duration: 1000 }));
  play('C', to(box, { z: 1, duration: 2000 }));
  await flush();
  clock.moveTo(150);
  out.length = 0;
  hookAt = command === 'reset, cutting B' ? 1000 : 100;
  try {
    if (command === 'cancel B') b.cancel();
    else if (command === 'finish B') b.finish();
    else if (command === 'release B') b.release();
    else if (command === 'reset' || command === 'reset, cutting B')
      player.reset();
    else if (command === 'play D') play('D', to(box, { w: 1, duration: 100 }));
    else if (command === 'update') player.update(() => out.push('render'));
    else clock.tick(150);
    out.push(`${command} returns`);
  } catch (e) {
    out.push(`${command} throws ${String(e)}`);
  }
  out.push(played.map(([n, pb]) => `${n} ${pb.state} to ${pb.end}`).join(', '));
  const after = player.after(a, (t) => `at ${t}`);
  await flush();
  out.push(`after A: ${String(await after)}`);
  player.dispose();
  await flush();
  return out;
}

/**
 * What each case gives. A dispose is followed by no draw (item 199; on
 * c8d431f the play, the update and the frame drew 150 after it). On 5a379d1
 * a control of B threw "unknown placement" after a reset, a reset that cut
 * B threw "dropBefore: unknown reset" after a reset from B's cancellation,
 * and after a dispose the controls, the reset and the update went on (the
 * update's render ran), the play gave a playback that never settles, and
 * the frame sent its 'frame' event. A reset at 50 or at 120 is refused on
 * every command (item 200): a command that settles A 'ended' closes the
 * times before its own, as a write does. On 359eee5 the controls and the
 * reset took either one from A's cancellation, A ended to 50 or 100, B and C
 * cancelled to it.
 */
const EXPECTED: Record<string, string[]> = {
  'cancel B, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'cancel B returns',
    'A ended to 100, B cancelled to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B cancelled',
    'after A: at 150',
    'C cancelled',
  ],
  'cancel B, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'cancel B returns',
    'A ended to 100, B cancelled to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B cancelled',
    'after A: at 150',
    'C cancelled',
  ],
  'cancel B, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'cancel B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
  ],
  'cancel B, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'cancel B throws TempoError: cancel: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'finish B, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'finish B returns',
    'A ended to 100, B finished to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B finished',
    'after A: at 150',
    'C cancelled',
  ],
  'finish B, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'finish B returns',
    'A ended to 100, B finished to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B finished',
    'after A: at 150',
    'C cancelled',
  ],
  'finish B, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'finish B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
  ],
  'finish B, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'finish B throws TempoError: finish: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'release B, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'release B returns',
    'A ended to 100, B cancelled to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B cancelled',
    'after A: at 150',
    'C cancelled',
  ],
  'release B, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'release B returns',
    'A ended to 100, B cancelled to 150, C running to 2000',
    'draw 150',
    'A ended',
    'B cancelled',
    'after A: at 150',
    'C cancelled',
  ],
  'release B, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'release B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
  ],
  'release B, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'release B throws TempoError: release: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'reset, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'reset returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'A ended',
    'B cancelled',
    'C cancelled',
    'after A: at 150',
  ],
  'reset, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'reset returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'A ended',
    'B cancelled',
    'C cancelled',
    'after A: at 150',
  ],
  'reset, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'draw 150',
    'reset returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
  ],
  'reset, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'reset throws TempoError: reset: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'reset, cutting B, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 1000',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'reset, cutting B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'A ended',
    'B cancelled',
    'C cancelled',
    'after A: at 150',
  ],
  'reset, cutting B, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 1000',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'reset, cutting B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'A ended',
    'B cancelled',
    'C cancelled',
    'after A: at 150',
  ],
  'reset, cutting B, with a reset': [
    'reset from the cancellation of the timer at 1000',
    'draw 150',
    'reset, cutting B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'A ended',
    'C cancelled',
    'B cancelled',
    'after A: at 150',
  ],
  'reset, cutting B, with a dispose': [
    'dispose from the cancellation of the timer at 1000',
    'reset, cutting B returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'A ended',
    'C cancelled',
    'B cancelled',
    'after A: undefined',
  ],
  'play D, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'draw 150',
    'play D returns',
    'A ended to 100, B running to 1000, C running to 2000, D running to 250',
    'draw 150',
    'A ended',
    'after A: at 150',
    'B cancelled',
    'C cancelled',
    'D cancelled',
  ],
  'play D, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'draw 150',
    'play D returns',
    'A ended to 100, B running to 1000, C running to 2000, D running to 250',
    'draw 150',
    'A ended',
    'after A: at 150',
    'B cancelled',
    'C cancelled',
    'D cancelled',
  ],
  'play D, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'draw 150',
    'draw 150',
    'play D returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150, D running to 250',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
    'D cancelled',
  ],
  'play D, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'play D throws TempoError: play: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'update, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'render',
    'draw 150',
    'update returns',
    'A ended to 100, B running to 1000, C running to 2000',
    'draw 150',
    'A ended',
    'after A: at 150',
    'B cancelled',
    'C cancelled',
  ],
  'update, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150 and at most the command time 150',
    'draw 150',
    'render',
    'draw 150',
    'update returns',
    'A ended to 100, B running to 1000, C running to 2000',
    'draw 150',
    'A ended',
    'after A: at 150',
    'B cancelled',
    'C cancelled',
  ],
  'update, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150',
    'draw 150',
    'render',
    'draw 150',
    'update returns',
    'A ended to 100, B cancelled to 150, C cancelled to 150',
    'draw 150',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150',
  ],
  'update, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'update throws TempoError: update: the player is disposed',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
  'frame, with a reset at 50': [
    'reset at 50 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 50 is not allowed; it must be at or after 150.00000000000003 and at most the command time 150.00000000000003',
    'draw 150',
    'frame 150',
    'frame returns',
    'A ended to 100, B running to 1000, C running to 2000',
    'draw 150.00000000000003',
    'A ended',
    'after A: at 150.00000000000003',
    'B cancelled',
    'C cancelled',
  ],
  'frame, with a reset at 120': [
    'reset at 120 from the cancellation of the timer at 100',
    '  it throws TempoError: reset: at 120 is not allowed; it must be at or after 150.00000000000003 and at most the command time 150.00000000000003',
    'draw 150',
    'frame 150',
    'frame returns',
    'A ended to 100, B running to 1000, C running to 2000',
    'draw 150.00000000000003',
    'A ended',
    'after A: at 150.00000000000003',
    'B cancelled',
    'C cancelled',
  ],
  'frame, with a reset': [
    'reset from the cancellation of the timer at 100',
    'draw 150.00000000000003',
    'draw 150',
    'frame 150',
    'frame returns',
    'A ended to 100, B cancelled to 150.00000000000003, C cancelled to 150.00000000000003',
    'draw 150.00000000000003',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: at 150.00000000000003',
  ],
  'frame, with a dispose': [
    'dispose from the cancellation of the timer at 100',
    'frame returns',
    'A ended to 100, B cancelled to 1000, C cancelled to 2000',
    'B cancelled',
    'C cancelled',
    'A ended',
    'after A: undefined',
  ],
};

describe('a reset or a dispose from the timer cancellation of a playback a command settles (item 198)', () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const [command, nested] = name.split(', with a ') as [
      (typeof COMMANDS)[number],
      (typeof NESTED)[number],
    ];
    test(name, async () => {
      for (const on of [true, false]) {
        const saved = settleIndexSwitch.on;
        settleIndexSwitch.on = on;
        try {
          expect(
            await nestedRun(command, nested),
            `heap ${on ? 'on' : 'off'}`
          ).toEqual(expected);
        } finally {
          settleIndexSwitch.on = saved;
        }
      }
    });
  }

  test("every playback that settles 'ended' keeps its natural end, on every command and nested call (item 200)", async () => {
    await bothHeaps(async () => {
      for (const command of COMMANDS) {
        for (const nested of NESTED) {
          const played: [string, Playback][] = [];
          await nestedRun(command, nested, played);
          for (const [name, pb] of played) {
            if (pb.state !== 'ended') continue;
            expect(pb.end, `${command}, with a ${nested}: ${name}`).toBe(
              pb.at + pb.duration
            );
          }
        }
      }
    });
  });
});

describe('a playback a command settles ended keeps its natural end (item 200)', () => {
  test("C, ending at 120 after A: a reset at 50 from C's cancellation is refused", async () => {
    // A ends at 100, C at 120 and B at 1000; B.cancel() at 150 settles A,
    // then C; the cancellation of C's timer resets to 50. On 359eee5 C ended
    // to 50, while A, out of the running set, kept 100.
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states, entries } =
        hookedPlayer();
      play('A', 'x', 100);
      play('C', 'z', 120);
      const b = play('B', 'y', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(120, () =>
        attempt(out, 'reset at 50', () => player.reset({ at: 50 }))
      );
      attempt(out, 'cancel B', () => b.cancel());
      out.push(states(), entries());
      await flush();
      player.dispose();
      expect(out).toEqual([
        'hook at 120',
        'reset at 50 throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
        'draw 150',
        'cancel B returns',
        'A ended to 100, C ended to 120, B cancelled to 150',
        'entries place@0 place@0 place@0 cancel@150',
        'A ended',
        'C ended',
        'B cancelled',
      ]);
    });
  });

  test("a control at 120: the floor is the control's time, not the clock's", async () => {
    // B.cancel({ at: 120 }) at 150 settles A; from A's cancellation a reset
    // at 110 is refused, and one at 120 acts.
    for (const resetAt of [110, 120]) {
      await bothHeaps(async () => {
        const { clock, player, hooks, out, play, states, entries } =
          hookedPlayer();
        play('A', 'x', 100);
        const b = play('B', 'y', 1000);
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(100, () =>
          attempt(out, `reset at ${resetAt}`, () =>
            player.reset({ at: resetAt })
          )
        );
        attempt(out, 'cancel B', () => b.cancel({ at: 120 }));
        out.push(states(), entries());
        await flush();
        player.dispose();
        expect(out).toEqual(
          resetAt === 110
            ? [
                'hook at 100',
                'reset at 110 throws TempoError: reset: at 110 is not allowed; it must be at or after 120 and at most the command time 120',
                'draw 120',
                'cancel B returns',
                'A ended to 100, B cancelled to 120',
                'entries place@0 place@0 cancel@120',
                'A ended',
                'B cancelled',
              ]
            : [
                'hook at 100',
                'draw 120',
                'reset at 120 returns',
                'cancel B returns',
                'A ended to 100, B cancelled to 120',
                'entries reset@120',
                'B cancelled',
                'A ended',
              ]
        );
      });
    }
  });

  test('a control that threw from a settlement before it acted: a later reset still goes no earlier than its time', async () => {
    // C.cancel() at 150 settles A and B 'ended', and A's cancellation throws
    // before the cancel acts: nothing is written. A reset at 50 then is
    // refused. On 359eee5 it was taken, and C cancelled to 50, with A and B
    // ended to 100 and 120. With the clock gone back to 110, a reset with no
    // `at` takes 150: the command time does not go back either (on 359eee5,
    // and with only the floor raised, it was 110, before B's end).
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states, entries } =
        hookedPlayer();
      play('A', 'x', 100);
      play('B', 'y', 120);
      const c = play('C', 'z', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(100, () => {
        throw new Error('the cancellation of A');
      });
      attempt(out, 'cancel C', () => c.cancel());
      attempt(out, 'reset at 50', () => player.reset({ at: 50 }));
      out.push(states());
      await flush();
      clock.t = 110;
      attempt(out, 'reset', () => player.reset());
      out.push(states(), entries());
      await flush();
      player.dispose();
      expect(out).toEqual([
        'hook at 100',
        'cancel C throws Error: the cancellation of A',
        'reset at 50 throws TempoError: reset: at 50 is not allowed; it must be at or after 150 and at most the command time 150',
        'A ended to 100, B ended to 120, C running to 1000',
        'A ended',
        'B ended',
        'draw 150',
        'reset returns',
        'A ended to 100, B ended to 120, C cancelled to 150',
        'entries reset@150',
        'C cancelled',
      ]);
    });
  });
});

/**
 * A player on a clock whose cancellation of the timer at `at` runs the
 * hook set for that time, once. `out` gets every draw, hook and
 * settlement, in order.
 */
function hookedPlayer() {
  const clock = new FakeClock();
  const timeout = clock.timeout.bind(clock);
  const hooks = new Map<number, () => void>();
  const out: string[] = [];
  clock.timeout = (at, cb) => {
    const cancel = timeout(at, cb);
    return () => {
      cancel();
      const hook = hooks.get(at);
      if (!hook) return;
      hooks.delete(at);
      out.push(`hook at ${at}`);
      hook();
    };
  };
  const player = createPlayer({ clock, draw: (t) => out.push(`draw ${t}`) });
  player.on('error', (e) => out.push(`error ${String(e)}`));
  const box = { x: 0, y: 0, z: 0, w: 0 };
  const played: [string, Playback][] = [];
  const play = (
    name: string,
    key: keyof typeof box,
    duration: number,
    at?: number
  ) => {
    const pb = player.play(to(box, { [key]: 1, duration }), { at });
    played.push([name, pb]);
    void pb.finished.then(({ outcome }) => out.push(`${name} ${outcome}`));
    return pb;
  };
  const states = () =>
    played.map(([n, pb]) => `${n} ${pb.state} to ${pb.end}`).join(', ');
  const entries = () =>
    'entries ' +
    player.core.entries
      .map((e) => `${e.kind}@${(e as { at: number }).at}`)
      .join(' ');
  return { clock, player, hooks, out, box, play, states, entries };
}

/** Runs `fn`, recording what it returns or throws. */
function attempt(out: string[], what: string, fn: () => unknown): void {
  try {
    fn();
    out.push(`${what} returns`);
  } catch (e) {
    out.push(`${what} throws ${String(e)}`);
  }
}

/** A target whose setter of `q` throws `message` once, while armed. */
function throwingBox(message: string) {
  return {
    v: 0,
    armed: false,
    get q() {
      return this.v;
    },
    set q(v: number) {
      if (this.armed) {
        this.armed = false;
        throw new Error(message);
      }
      this.v = v;
    },
  };
}

/** Runs `fn` with `reportError` recording into the array it is given. */
async function reporting(
  fn: (reported: unknown[]) => Promise<void>
): Promise<void> {
  const reported: unknown[] = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
  try {
    await fn(reported);
  } finally {
    vi.unstubAllGlobals();
  }
}

/** Runs `fn` with the heap of natural ends on, then off. */
async function bothHeaps(fn: () => Promise<void>): Promise<void> {
  for (const on of [true, false]) {
    const saved = settleIndexSwitch.on;
    settleIndexSwitch.on = on;
    try {
      await fn();
    } finally {
      settleIndexSwitch.on = saved;
    }
  }
}

describe('a throw from user code in a settlement cuts nothing short', () => {
  test('a dispose from a reset run from a timer cancellation: every settled playback resolves', async () => {
    // A ends at 100, B at 120, C at 1000. C.cancel() at 150 settles A; A's
    // cancellation resets, the reset settles B, and B's cancellation
    // disposes. The reset then throws through A's settlement.
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states } = hookedPlayer();
      play('A', 'x', 100);
      play('B', 'y', 120);
      const c = play('C', 'z', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(100, () => player.reset());
      hooks.set(120, () => player.dispose());
      attempt(out, 'cancel C', () => c.cancel());
      out.push(states());
      await flush();
      expect(out).toEqual([
        'hook at 100',
        'hook at 120',
        'cancel C throws TempoError: reset: the player is disposed',
        'A ended to 100, B ended to 120, C cancelled to 1000',
        'C cancelled',
        'B ended',
        'A ended',
      ]);
    });
  });

  test('a timer cancellation that throws: the other ended playbacks still settle, then the command throws', async () => {
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states } = hookedPlayer();
      play('A', 'x', 100);
      play('B', 'y', 120);
      const c = play('C', 'z', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(100, () => {
        throw new Error('the cancellation of A');
      });
      attempt(out, 'cancel C', () => c.cancel());
      out.push(states());
      // A and B left the running set: only C's end is in the heap.
      if (settleIndexSwitch.on) expect(player.settleIndexSize).toBe(1);
      await flush();
      // The cancel throws before it acts: C still runs, and a second one
      // cancels it.
      attempt(out, 'cancel C', () => c.cancel());
      out.push(states());
      clock.advance(3000);
      await flush();
      player.dispose();
      expect(out).toEqual([
        'hook at 100',
        'cancel C throws Error: the cancellation of A',
        'A ended to 100, B ended to 120, C running to 1000',
        'A ended',
        'B ended',
        'draw 150',
        'cancel C returns',
        'A ended to 100, B ended to 120, C cancelled to 150',
        'C cancelled',
      ]);
    });
  });

  test("a reset whose cut playback's timer cancellation throws settles the others and finishes, then throws", async () => {
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states, entries } =
        hookedPlayer();
      play('B', 'y', 1000);
      play('C', 'z', 2000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(1000, () => {
        throw new Error('the cancellation of B');
      });
      attempt(out, 'reset', () => player.reset());
      out.push(states(), entries());
      await flush();
      player.dispose();
      expect(out).toEqual([
        'hook at 1000',
        'draw 150',
        'reset throws Error: the cancellation of B',
        'B cancelled to 150, C cancelled to 150',
        'entries reset@150',
        'B cancelled',
        'C cancelled',
      ]);
    });
  });

  test('a dispose whose timer cancellations throw settles every playback and drops every after, then throws', async () => {
    const { player, hooks, out, play, states } = hookedPlayer();
    const a = play('A', 'x', 100);
    play('B', 'y', 1000);
    await flush();
    out.length = 0;
    hooks.set(100, () => {
      throw new Error('the cancellation of A');
    });
    hooks.set(500, () => {
      throw new Error('the cancellation of the after at 500');
    });
    const afterA = player.after(a, () => 'ran');
    const at500 = player.after(500, () => 'ran');
    attempt(out, 'dispose', () => player.dispose());
    out.push(states());
    out.push(`after A: ${String(await afterA)}`);
    out.push(`after 500: ${String(await at500)}`);
    attempt(out, 'play', () => player.play(to({ x: 0 }, { x: 1 })));
    expect(out).toEqual([
      'hook at 100',
      'hook at 500',
      'dispose throws Error: the cancellation of A',
      'A cancelled to 100, B cancelled to 1000',
      'A cancelled',
      'B cancelled',
      'after A: undefined',
      'after 500: undefined',
      'play throws TempoError: play: the player is disposed',
    ]);
  });
});

describe('an after callback that user code before it stopped does not run', () => {
  for (const by of ['a settlement in its write', 'its timer cancellation'])
    test(`a dispose from ${by} drops it`, async () => {
      const { clock, player, hooks, out, play } = hookedPlayer();
      if (by === 'a settlement in its write') play('A', 'x', 100);
      await flush();
      out.length = 0;
      hooks.set(by === 'a settlement in its write' ? 100 : 150, () =>
        player.dispose()
      );
      const result = player.after(150, (t) => {
        out.push(`after at ${t}`);
        return 'ran';
      });
      clock.moveTo(150);
      attempt(out, 'write', () => player.write());
      out.push(`after: ${String(await result)}`);
      expect(out).toEqual([
        // Nothing is drawn after the dispose (issue 1, item 199).
        by === 'a settlement in its write' ? 'hook at 100' : 'hook at 150',
        'write throws TempoError: write: the player is disposed',
        ...(by === 'a settlement in its write' ? ['A ended'] : []),
        'after: undefined',
      ]);
    });

  test('a throw from its timer cancellation leaves it pending: the next write runs it', async () => {
    const { clock, player, hooks, out } = hookedPlayer();
    hooks.set(150, () => {
      throw new Error('the cancellation of the after');
    });
    const result = player.after(150, (t) => {
      out.push(`after at ${t}`);
      return 'ran';
    });
    clock.moveTo(150);
    attempt(out, 'write', () => player.write());
    attempt(out, 'write', () => player.write());
    out.push(`after: ${String(await result)}`);
    player.dispose();
    expect(out).toEqual([
      'hook at 150',
      'write throws Error: the cancellation of the after',
      'draw 150',
      'after at 150',
      'draw 150',
      'write returns',
      'after: ran',
    ]);
  });
});

describe("user code in a command's steps acts at the command's time", () => {
  // A plays 0→100 and B 0→1000; the clock moves to 150 with no timer run.
  // The command, at 120 or at the command time, settles A, and A's timer
  // cancellation runs the nested command, which acts at the outer
  // command's time: before the command's own entry, and in time order.
  const CASES = {
    'B.cancel, with a play of D': {
      nested: (c: Scene) => c.play('D', 'w', 100),
      command: (c: Scene, at?: number) => c.b.cancel({ at }),
    },
    'reset, with a reset': {
      nested: (c: Scene) => c.player.reset(),
      command: (c: Scene, at?: number) => c.player.reset({ at }),
    },
    'play of D, with a reset': {
      nested: (c: Scene) => c.player.reset(),
      command: (c: Scene, at?: number) => c.play('D', 'w', 100, at),
    },
    'reset, with a play of D': {
      nested: (c: Scene) => c.play('D', 'w', 100),
      command: (c: Scene, at?: number) => c.player.reset({ at }),
    },
  };
  type Scene = {
    player: ReturnType<typeof createPlayer>;
    b: Playback;
    play: (name: string, key: 'w', duration: number, at?: number) => unknown;
  };

  async function pinRun(
    name: keyof typeof CASES,
    at: number | undefined
  ): Promise<string[]> {
    const { clock, player, hooks, out, box, play, states, entries } =
      hookedPlayer();
    play('A', 'x', 100);
    const b = play('B', 'y', 1000);
    await flush();
    clock.moveTo(150);
    out.length = 0;
    const scene: Scene = { player, b, play };
    hooks.set(100, () => CASES[name].nested(scene));
    attempt(out, 'the command', () => CASES[name].command(scene, at));
    out.push(states(), entries());
    clock.advance(3000);
    await flush();
    out.push(`box ${JSON.stringify(box)}`);
    player.dispose();
    await flush();
    return out;
  }

  const EXPECTED: Record<string, string[]> = {
    'B.cancel, with a play of D, at 120': [
      'hook at 100',
      'draw 120',
      'draw 120',
      'draw 120',
      'the command returns',
      'A ended to 100, B cancelled to 120, D running to 220',
      'entries place@0 place@0 place@120 cancel@120',
      'draw 220',
      'A ended',
      'B cancelled',
      'D ended',
      'box {"x":1,"y":0.22560000000000002,"z":0,"w":1}',
    ],
    'B.cancel, with a play of D, at the command time': [
      'hook at 100',
      'draw 150',
      'draw 150',
      'draw 150',
      'the command returns',
      'A ended to 100, B cancelled to 150, D running to 250',
      'entries place@0 place@0 place@150 cancel@150',
      'draw 250',
      'A ended',
      'B cancelled',
      'D ended',
      'box {"x":1,"y":0.2775000000000001,"z":0,"w":1}',
    ],
    'reset, with a reset, at 120': [
      'hook at 100',
      'draw 120',
      'draw 120',
      'the command returns',
      'A ended to 100, B cancelled to 120',
      'entries reset@120',
      'B cancelled',
      'A ended',
      'box {"x":0,"y":0,"z":0,"w":0}',
    ],
    'reset, with a reset, at the command time': [
      'hook at 100',
      'draw 150',
      'draw 150',
      'the command returns',
      'A ended to 100, B cancelled to 150',
      'entries reset@150',
      'B cancelled',
      'A ended',
      'box {"x":0,"y":0,"z":0,"w":0}',
    ],
    'play of D, with a reset, at 120': [
      'hook at 100',
      'draw 120',
      'draw 120',
      'draw 120',
      'the command returns',
      'A ended to 100, B cancelled to 120, D running to 220',
      'entries reset@120 place@120',
      'draw 220',
      'B cancelled',
      'A ended',
      'D ended',
      'box {"x":0,"y":0,"z":0,"w":1}',
    ],
    'play of D, with a reset, at the command time': [
      'hook at 100',
      'draw 150',
      'draw 150',
      'draw 150',
      'the command returns',
      'A ended to 100, B cancelled to 150, D running to 250',
      'entries reset@150 place@150',
      'draw 250',
      'B cancelled',
      'A ended',
      'D ended',
      'box {"x":0,"y":0,"z":0,"w":1}',
    ],
    'reset, with a play of D, at 120': [
      'hook at 100',
      'draw 120',
      'draw 120',
      'draw 120',
      'the command returns',
      'A ended to 100, B cancelled to 120, D cancelled to 120',
      'entries reset@120',
      'A ended',
      'B cancelled',
      'D cancelled',
      'box {"x":0,"y":0,"z":0,"w":0}',
    ],
    'reset, with a play of D, at the command time': [
      'hook at 100',
      'draw 150',
      'draw 150',
      'draw 150',
      'the command returns',
      'A ended to 100, B cancelled to 150, D cancelled to 150',
      'entries reset@150',
      'A ended',
      'B cancelled',
      'D cancelled',
      'box {"x":0,"y":0,"z":0,"w":0}',
    ],
  };

  for (const name of Object.keys(CASES) as (keyof typeof CASES)[]) {
    for (const at of [120, undefined]) {
      const label = `${name}, at ${at ?? 'the command time'}`;
      test(label, async () => {
        await bothHeaps(async () => {
          expect(await pinRun(name, at)).toEqual(EXPECTED[label]);
        });
      });
    }
  }
});

test('update(): a render that disposes the player does not make it throw: it has acted (item 198)', async () => {
  const { player, out, play } = hookedPlayer();
  play('A', 'x', 1000);
  await flush();
  out.length = 0;
  attempt(out, 'update', () =>
    player.update(() => {
      out.push('render');
      player.dispose();
    })
  );
  attempt(out, 'write', () => player.write());
  await flush();
  expect(out).toEqual([
    'draw 0',
    'render',
    'update returns',
    'write throws TempoError: write: the player is disposed',
    'A cancelled',
  ]);
});

describe('user code a command runs before it acts has the command time (item 198, round 2)', () => {
  /**
   * A ends at 100 and B at 1000; the clock moves to 150 with no timer run,
   * and `command` runs at 120. `hook` runs from the clock's cancellation of
   * the timer at `hookAt`. Returns the draws, the entries and what the
   * hook recorded.
   */
  async function at120(
    command: 'play' | 'cancel' | 'reset',
    hookAt: number,
    setup: (player: ReturnType<typeof createPlayer>) => void,
    hook: (player: ReturnType<typeof createPlayer>) => void
  ) {
    const clock = new FakeClock();
    const timeout = clock.timeout.bind(clock);
    const draws: number[] = [];
    const player = createPlayer({ clock, draw: (t) => draws.push(t) });
    let armed = false;
    clock.timeout = (at, cb) => {
      const cancel = timeout(at, cb);
      return () => {
        cancel();
        if (!armed || at !== hookAt) return;
        armed = false;
        hook(player);
      };
    };
    player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    const b = player.play(to({ x: 0 }, { x: 1, duration: 1000 }));
    setup(player);
    clock.moveTo(150);
    draws.length = 0;
    armed = true;
    if (command === 'play')
      player.play(to({ x: 0 }, { x: 1, duration: 100 }), { at: 120 });
    else if (command === 'cancel') b.cancel({ at: 120 });
    else player.reset({ at: 120 });
    const entries = player.core.entries.map((e) => e.at);
    player.dispose();
    return { draws, entries };
  }

  for (const command of ['play', 'cancel', 'reset'] as const) {
    test(`${command} at 120: an after run from a settlement's timer cancellation leaves the command's time pinned`, async () => {
      await bothHeaps(async () => {
        let ranAt = -1;
        let placedAt = -1;
        const { draws, entries } = await at120(
          command,
          100,
          () => {},
          (player) => {
            void player.after(-1, (t) => {
              ranAt = t;
            });
            placedAt = player.play(to({ y: 0 }, { y: 1, duration: 100 })).at;
          }
        );
        expect(ranAt).toBe(120);
        expect(placedAt).toBe(120);
        expect(draws.length).toBeGreaterThan(0);
        expect(draws.every((t) => t === 120)).toBe(true);
        expect(entries).toEqual([...entries].sort((x, y) => x - y));
      });
    });

    test(`${command} at 120: user code in the timer cancellation of an after its drain runs has that after's time`, async () => {
      await bothHeaps(async () => {
        let ranAt = -1;
        let placedAt = -1;
        const { draws, entries } = await at120(
          command,
          110,
          (player) => {
            void player.after(110, (t) => {
              ranAt = t;
            });
          },
          (player) => {
            placedAt = player.play(to({ y: 0 }, { y: 1, duration: 100 })).at;
          }
        );
        expect(placedAt).toBe(110);
        expect(ranAt).toBe(110);
        expect(draws).toEqual([...draws].sort((x, y) => x - y));
        expect(draws.every((t) => t <= 120)).toBe(true);
        expect(entries).toEqual([...entries].sort((x, y) => x - y));
      });
    });
  }

  test('an after its own write threw from is pending again, and the next write runs it', async () => {
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play } = hookedPlayer();
      play('A', 'x', 100);
      play('B', 'y', 1000);
      await flush();
      void player
        .after(120, (t) => {
          out.push(`after runs at ${t}`);
          return 'ok';
        })
        .then((v) => out.push(`after resolves ${String(v)}`));
      clock.moveTo(150);
      out.length = 0;
      hooks.set(100, () => {
        throw new Error('from the cancellation');
      });
      attempt(out, 'write', () => player.write());
      await flush();
      attempt(out, 'write', () => player.write());
      await flush();
      expect(out.filter((l) => !l.startsWith('draw '))).toEqual([
        'hook at 100',
        'write throws Error: from the cancellation',
        'A ended',
        'after runs at 120',
        'write returns',
        'after resolves ok',
      ]);
      player.dispose();
    });
  });

  test("a control's own drain: user code in an after's timer cancellation acts no earlier than the control's entry", async () => {
    // B.cancel({ at: 120 }) at 150: B's settlement registers after(110), and
    // the control's drain, after its entry, runs it; the cancellation of its
    // timer plays E.
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, entries } = hookedPlayer();
      const b = play('B', 'y', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(1000, () => {
        void player.after(110, (t) => {
          out.push(`after runs at ${t}`);
        });
      });
      hooks.set(110, () => {
        out.push(`E at ${play('E', 'w', 10).at}`);
      });
      attempt(out, 'cancel B', () => b.cancel({ at: 120 }));
      out.push(entries());
      await flush();
      expect(out.filter((l) => !l.startsWith('draw '))).toEqual([
        'hook at 1000',
        'hook at 110',
        'E at 120',
        'after runs at 120',
        'cancel B returns',
        'entries place@0 cancel@120 place@120',
        'B cancelled',
      ]);
      player.dispose();
    });
  });

  test('a reset: a throw from its final write is reported after the throw from its cut settlement', async () => {
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
    try {
      await bothHeaps(async () => {
        reported.length = 0;
        const { clock, player, hooks, out } = hookedPlayer();
        let armed = false;
        const box = {
          v: 0,
          get x() {
            return this.v;
          },
          set x(v: number) {
            if (armed) {
              armed = false;
              throw new Error('from the write');
            }
            this.v = v;
          },
        };
        player.play(to(box, { x: 1, duration: 1000 }));
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(1000, () => {
          armed = true;
          throw new Error('from the cut settlement');
        });
        attempt(out, 'reset', () => player.reset({ at: 120 }));
        await flush();
        expect(out.filter((l) => !l.startsWith('draw '))).toEqual([
          'hook at 1000',
          'reset throws Error: from the cut settlement',
        ]);
        expect(reported.map(String)).toEqual(['Error: from the write']);
        player.dispose();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('errors after the first that a settling loop goes on past are reported', async () => {
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
    try {
      await bothHeaps(async () => {
        reported.length = 0;
        const { clock, player, hooks, out, play } = hookedPlayer();
        play('A', 'x', 100);
        play('C', 'z', 120);
        play('B', 'y', 1000);
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(100, () => {
          throw new Error('first');
        });
        hooks.set(120, () => {
          throw new Error('second');
        });
        attempt(out, 'write', () => player.write());
        await flush();
        expect(out.filter((l) => !l.startsWith('draw '))).toEqual([
          'hook at 100',
          'hook at 120',
          'write throws Error: first',
          'A ended',
          'C ended',
        ]);
        expect(reported.map(String)).toEqual(['Error: second']);
        player.dispose();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a timer or a frame writes no earlier than the last entry (item 202)', () => {
  // B plays 0→1000 on a target whose setter throws once; at 150,
  // B.cancel({ at: 120 }) appends its entry and its write throws. On
  // 1e1949c the write recorded nothing, so after(110) was then registered
  // with a timer, and that timer, or a frame stamped 115, wrote and drew at
  // 120, the cancel's time (item 202). Since item 207 the write records
  // 120 before its setters run: after(110) is late and runs at once, at the
  // command time, 150, and a frame stamped 115 writes at 150. Neither case
  // now reaches the bound by the last entry on its own, and no path is
  // known that does: a command that has appended writes at its entry's
  // time whatever user code throws, unless user code disposes the player
  // or resets it, and that reset writes at its own entry. The bound stays
  // as a guard.
  for (const by of ['the timer at 110', 'a frame stamped 115'] as const)
    test(by, async () => {
      await bothHeaps(async () => {
        const { clock, player, out, entries } = hookedPlayer();
        player.on('frame', (f) => out.push(`frame ${f.time}`));
        let armed = false;
        const box = {
          v: 0,
          get q() {
            return this.v;
          },
          set q(v: number) {
            if (armed) {
              armed = false;
              throw new Error('from the write');
            }
            this.v = v;
          },
        };
        const b = player.play(to(box, { q: 1, duration: 1000 }));
        await flush();
        clock.moveTo(150);
        out.length = 0;
        armed = true;
        attempt(out, 'cancel B', () => b.cancel({ at: 120 }));
        void player.after(110, (t) => {
          out.push(`after runs at ${t}`);
        });
        if (by === 'the timer at 110') clock.advance(150);
        else clock.tick(115);
        await flush();
        out.push(entries());
        player.dispose();
        expect(out).toEqual([
          'draw 120',
          'cancel B throws Error: from the write',
          'draw 150',
          'after runs at 150',
          ...(by === 'the timer at 110' ? [] : ['draw 150', 'frame 150']),
          'entries place@0 cancel@120',
        ]);
      });
    });
});

describe('a throw from user code after a command has acted cuts none of its steps short (item 201)', () => {
  // B plays 0→1000 with an after on it; at 150 a control of B appends, and
  // the cancellation of B's own timer throws. The control still drains
  // (the after on B runs at 150, unless a release dropped it) and writes,
  // then throws.
  for (const kind of ['cancel', 'finish', 'release'] as const)
    test(`${kind} B: its own timer cancellation throws`, async () => {
      await bothHeaps(async () => {
        const { clock, player, hooks, out, play, states, entries } =
          hookedPlayer();
        const b = play('B', 'y', 1000);
        void player
          .after(b, (t) => {
            out.push(`after B runs at ${t}`);
            return 'ran';
          })
          .then((v) => out.push(`after B resolves ${String(v)}`));
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(1000, () => {
          throw new Error('from the cancellation of B');
        });
        attempt(out, kind, () => b[kind]());
        out.push(states(), entries());
        await flush();
        player.dispose();
        expect(out).toEqual([
          'hook at 1000',
          ...(kind === 'release' ? [] : ['draw 150', 'after B runs at 150']),
          'draw 150',
          `${kind} throws Error: from the cancellation of B`,
          `B ${kind === 'finish' ? 'finished' : 'cancelled'} to 150`,
          `entries place@0 ${kind}@150`,
          `B ${kind === 'finish' ? 'finished' : 'cancelled'}`,
          `after B resolves ${kind === 'release' ? 'undefined' : 'ran'}`,
        ]);
      });
    });

  test('play(): a throw from its write after it appended still leaves the playback its end timer', async () => {
    await bothHeaps(async () => {
      const { clock, player, out } = hookedPlayer();
      let armed = false;
      const box = {
        v: 0,
        get q() {
          return this.v;
        },
        set q(v: number) {
          if (armed) {
            armed = false;
            throw new Error('from the write');
          }
          this.v = v;
        },
      };
      await flush();
      clock.moveTo(150);
      armed = true;
      attempt(out, 'play D', () =>
        player.play(to(box, { q: 1, duration: 100 }))
      );
      out.push(`entries ${player.core.entries.map((e) => e.at).join(' ')}`);
      clock.advance(300);
      out.push(`q ${box.q}`);
      player.dispose();
      expect(out).toEqual([
        'draw 150',
        'draw 150',
        'play D throws Error: from the write',
        'entries 150',
        'draw 250',
        'q 1',
      ]);
    });
  });

  for (const by of ['write()', 'a frame'] as const)
    test(`${by}: a settlement's timer cancellation that throws cuts none of the write short`, async () => {
      await bothHeaps(async () => {
        const { clock, player, hooks, out, play } = hookedPlayer();
        player.on('frame', (f) => out.push(`frame ${f.time}`));
        play('A', 'x', 100);
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(100, () => {
          throw new Error('from the cancellation of A');
        });
        attempt(out, by, () =>
          by === 'write()' ? player.write() : clock.frameOnly(150)
        );
        clock.paint();
        await flush();
        player.dispose();
        expect(out).toEqual([
          'hook at 100',
          'draw 150',
          `${by} throws Error: from the cancellation of A`,
          // The frame event goes out at the paint.
          ...(by === 'a frame' ? ['frame 150'] : []),
          'A ended',
        ]);
      });
    });

  test('reset(): a throw from its write still drops the entries before it and the callbacks of what it cut', async () => {
    await bothHeaps(async () => {
      const { clock, player, out, entries } = hookedPlayer();
      let armed = false;
      const box = {
        v: 0,
        get q() {
          return this.v;
        },
        set q(v: number) {
          if (armed) {
            armed = false;
            throw new Error('from the write');
          }
          this.v = v;
        },
      };
      const b = player.play(to(box, { q: 1, duration: 1000 }));
      void b.finished.then(({ outcome }) => out.push(`B ${outcome}`));
      void player
        .after(b, () => 'ran')
        .then((v) => out.push(`after B resolves ${String(v)}`));
      await flush();
      clock.moveTo(150);
      out.length = 0;
      armed = true;
      attempt(out, 'reset', () => player.reset());
      out.push(entries());
      await flush();
      player.dispose();
      expect(out).toEqual([
        'draw 150',
        'reset throws Error: from the write',
        'entries reset@150',
        'B cancelled',
        'after B resolves undefined',
      ]);
    });
  });

  test("play(): a throw from the clock's timeout after its write threw is reported; the write's is thrown", async () => {
    await reporting(async (reported) => {
      await bothHeaps(async () => {
        reported.length = 0;
        const { clock, player, out } = hookedPlayer();
        const box = throwingBox('from the write');
        const timeout = clock.timeout;
        let timeoutArmed = false;
        clock.timeout = (at, cb) => {
          if (timeoutArmed) {
            timeoutArmed = false;
            throw new Error('from the timeout');
          }
          return timeout(at, cb);
        };
        clock.moveTo(150);
        box.armed = true;
        timeoutArmed = true;
        attempt(out, 'play D', () =>
          player.play(to(box, { q: 1, duration: 100 }))
        );
        player.dispose();
        expect(out).toEqual([
          'draw 150',
          'draw 150',
          'play D throws Error: from the write',
        ]);
        expect(reported.map(String)).toEqual(['Error: from the timeout']);
      });
    });
  });

  test("update(): a throw from its second write after the render threw is reported; the render's is thrown", async () => {
    await reporting(async (reported) => {
      await bothHeaps(async () => {
        reported.length = 0;
        const { clock, player, out } = hookedPlayer();
        const box = throwingBox('from the write');
        player.play(to(box, { q: 1, duration: 1000 }));
        await flush();
        clock.moveTo(150);
        out.length = 0;
        attempt(out, 'update', () =>
          player.update(() => {
            out.push('render');
            box.v = 0.5;
            box.armed = true;
            throw new Error('from the render');
          })
        );
        out.push(`q ${box.q}`);
        player.dispose();
        expect(out).toEqual([
          'draw 150',
          'render',
          'draw 150',
          'update throws Error: from the render',
          'q 0.5',
        ]);
        expect(reported.map(String)).toEqual(['Error: from the write']);
      });
    });
  });

  test("a control's drain: a throw from an after's write still leaves the control its write", async () => {
    // B plays 0→1000 with an after on it; at 150 B.cancel() appends and
    // settles B, and the drain runs the after, whose write throws in the
    // setter. The control still writes and draws 150, then throws; the
    // after is pending again, and the next write runs it.
    await bothHeaps(async () => {
      const { clock, player, out } = hookedPlayer();
      const box = throwingBox('from the write');
      const b = player.play(to(box, { q: 1, duration: 1000 }));
      void player.after(b, (t) => {
        out.push(`after B runs at ${t}`);
      });
      await flush();
      clock.moveTo(150);
      out.length = 0;
      box.armed = true;
      attempt(out, 'cancel B', () => b.cancel());
      out.push(`q ${box.q}`);
      attempt(out, 'write', () => player.write());
      player.dispose();
      expect(out).toEqual([
        'draw 150',
        'draw 150',
        'cancel B throws Error: from the write',
        'q 0.2775000000000001',
        'draw 150',
        'after B runs at 150',
        'draw 150',
        'write returns',
      ]);
    });
  });

  // A plays 0→100. The timer at 100 (A's end) drains an after(100) first,
  // or a frame stamped 150 drains an after(120); the cancellation of the
  // after's timer throws. The timer or the frame still writes, so A ends,
  // then it throws; the after is pending again, and the next write runs it,
  // after the frame's time once a frame has written.
  for (const by of ['a timer', 'a frame'] as const)
    test(`${by}: a throw from user code in its drain still leaves it its write`, async () => {
      await bothHeaps(async () => {
        const { clock, player, hooks, out, play, states } = hookedPlayer();
        player.on('frame', (f) => out.push(`frame ${f.time}`));
        const afterAt = by === 'a timer' ? 100 : 120;
        play('A', 'x', 100);
        void player.after(afterAt, (t) => {
          out.push(`after runs at ${t}`);
        });
        await flush();
        out.length = 0;
        hooks.set(afterAt, () => {
          throw new Error('from the cancellation of the after');
        });
        if (by === 'a timer') {
          attempt(out, by, () => clock.advance(500));
        } else {
          clock.moveTo(150);
          attempt(out, by, () => clock.frameOnly(150));
          clock.paint();
        }
        out.push(states());
        await flush();
        clock.moveTo(500);
        attempt(out, 'write', () => player.write());
        player.dispose();
        expect(out).toEqual(
          by === 'a timer'
            ? [
                'hook at 100',
                'draw 100',
                'a timer throws Error: from the cancellation of the after',
                'A ended to 100',
                'A ended',
                'draw 100',
                'after runs at 100',
                'draw 500',
                'write returns',
              ]
            : [
                'hook at 120',
                'draw 150',
                'a frame throws Error: from the cancellation of the after',
                'frame 150',
                'A ended to 100',
                'A ended',
                'draw 150.00000000000003',
                'after runs at 150.00000000000003',
                'draw 500',
                'write returns',
              ]
        );
      });
    });

  test("dispose(): a throw from the clock's frame unsubscribe cuts none of the rest short", async () => {
    const clock = new FakeClock();
    const frame = clock.frame.bind(clock);
    clock.frame = (cb) => {
      const unsubscribe = frame(cb);
      return () => {
        unsubscribe();
        throw new Error('from the unsubscribe');
      };
    };
    const out: string[] = [];
    const player = createPlayer({ clock });
    const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    void a.finished.then(({ outcome }) => out.push(`A ${outcome}`));
    void player
      .after(500, () => 'ran')
      .then((v) => out.push(`after 500 resolves ${String(v)}`));
    attempt(out, 'dispose', () => player.dispose());
    attempt(out, 'play', () => player.play(to({ x: 0 }, { x: 1 })));
    await flush();
    expect(out).toEqual([
      'dispose throws Error: from the unsubscribe',
      'play throws TempoError: play: the player is disposed',
      'A cancelled',
      'after 500 resolves undefined',
    ]);
  });
});

describe('after a dispose from user code, nothing more is drawn (item 199)', () => {
  // B plays 0→1000; a frame at 150 opens the window, and B.cancel() in it
  // appends; the cancellation of B's timer disposes the player. The
  // command neither puts back the painted frame nor draws it again.
  test('a command in the frame window: no restore and no redraw of the painted frame', async () => {
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play } = hookedPlayer();
      const b = play('B', 'y', 1000);
      await flush();
      clock.moveTo(150);
      clock.frameOnly(150);
      await flush();
      out.length = 0;
      hooks.set(1000, () => player.dispose());
      attempt(out, 'cancel B', () => b.cancel());
      clock.paint();
      await flush();
      expect(out).toEqual(['hook at 1000', 'cancel B returns', 'B cancelled']);
    });
  });

  test("a target's draw that disposes the player is the last draw of the write", async () => {
    const out: string[] = [];
    const clock = new FakeClock();
    const player = createPlayer({ clock, draw: (t) => out.push(`draw ${t}`) });
    let armed = false;
    const target = (name: string) => ({
      x: 0,
      [drawTarget]() {
        out.push(`${name} draws`);
        if (armed && name === 'first') {
          armed = false;
          player.dispose();
        }
      },
    });
    const first = target('first');
    const second = target('second');
    player.play(to(first, { x: 1, duration: 1000 }));
    player.play(to(second, { x: 1, duration: 1000 }));
    clock.moveTo(150);
    out.length = 0;
    armed = true;
    attempt(out, 'write', () => player.write());
    expect(out).toEqual(['first draws', 'write returns']);
  });

  test("a command in the frame window whose own write's draw disposes: the page keeps the command's values", async () => {
    // B plays y 0→1000 on a target that draws itself; a frame at 150 paints
    // y 0.2775, and B.finish() in the window writes y 1, whose draw disposes
    // the player. The painted frame is not put back.
    await bothHeaps(async () => {
      const out: string[] = [];
      const clock = new FakeClock();
      const player = createPlayer({
        clock,
        draw: (t) => out.push(`draw ${t}`),
      });
      let armed = false;
      const box = {
        y: 0,
        [drawTarget]() {
          out.push(`box draws y ${box.y}`);
          if (armed) {
            armed = false;
            player.dispose();
          }
        },
      };
      const b = player.play(to(box, { y: 1, duration: 1000 }));
      clock.moveTo(150);
      clock.frameOnly(150);
      out.length = 0;
      armed = true;
      attempt(out, 'finish B', () => b.finish());
      clock.paint();
      out.push(`y ${box.y}`);
      expect(out).toEqual(['box draws y 1', 'finish B returns', 'y 1']);
    });
  });

  test("a draw's read of a target's drawFailure that disposes the player: no target draws, nor is read, after it", async () => {
    // Both targets' draws failed at 100. At 150 only the first one's value
    // changes; the read of its drawFailure before its draw disposes the
    // player. Neither it nor the second one draws, and the second one's
    // drawFailure is not read.
    const out: string[] = [];
    const clock = new FakeClock();
    const player = createPlayer({ clock, draw: () => out.push('host draws') });
    player.on('error', () => {});
    let failure: Error | undefined = new Error('from the draw');
    let fail = true;
    let armed = false;
    const first = {
      x: 0,
      [drawTarget]() {
        out.push('first draws');
        if (fail) throw failure;
        failure = undefined;
      },
      get [drawFailure]() {
        if (armed) {
          armed = false;
          out.push('dispose');
          player.dispose();
        }
        return failure;
      },
    };
    const kept = new Error('kept');
    const second = {
      x: 0,
      [drawTarget]() {
        out.push('second draws');
        throw kept;
      },
      get [drawFailure]() {
        out.push('second read');
        return kept;
      },
    };
    player.play(to(first, { x: 1, duration: 1000 }));
    player.play(to(second, { x: 1, duration: 100 }));
    clock.advance(100);
    out.length = 0;
    fail = false;
    armed = true;
    clock.moveTo(150);
    attempt(out, 'write', () => player.write());
    expect(out).toEqual(['dispose', 'write returns']);
  });
});

describe('a timer or a frame writes no earlier than what its drain wrote (item 201, round 2)', () => {
  for (const retry of ['timer', 'frame', 'write'] as const) {
    test(`a callback a throw left pending runs after the frame, and the ${retry} that runs it keeps what it set`, async () => {
      await bothHeaps(async () => {
        const clock = new FakeClock();
        const timeout = clock.timeout.bind(clock);
        let armed = false;
        clock.timeout = (at, cb) => {
          const cancel = timeout(at, cb);
          return () => {
            cancel();
            if (armed && at === 120) {
              armed = false;
              throw new Error('from the cancellation');
            }
          };
        };
        const draws: number[] = [];
        const player = createPlayer({ clock, draw: (t) => draws.push(t) });
        const frames: number[] = [];
        player.on('frame', (f) => frames.push(f.time));
        const box = { y: 0 };
        player.play(to(box, { y: 1, duration: 1000 }));
        const a = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        void player.after(120, (t) => {
          player.play(set(box, { y: 99 }), { at: t });
        });
        if (retry === 'timer') void player.after(130, () => {});
        armed = true;
        clock.moveTo(150);
        draws.length = 0;
        expect(() => clock.frameOnly(150)).toThrow('from the cancellation');
        clock.paint();
        expect(a.state).toBe('ended');
        if (retry === 'timer') clock.advance(500);
        else if (retry === 'frame') {
          frames.length = 0;
          clock.tick(150);
          // The frame is sent at the time it wrote, past its stamp.
          expect(frames).toEqual([draws.at(-1)]);
          expect(frames[0]).toBeGreaterThan(150);
        } else {
          clock.moveTo(500);
          player.write();
        }
        expect(box.y).toBe(99);
        expect(draws).toEqual([...draws].sort((x, y) => x - y));
        player.dispose();
      });
    });
  }
});

test('update(): a getter that throws after the render threw is reported, and what the render changed is put back (item 201, round 2)', () => {
  const reported: unknown[] = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
  try {
    const clock = new FakeClock();
    let armed = false;
    const target = {
      value: 0,
      get x() {
        if (armed) {
          armed = false;
          throw new Error('from the getter');
        }
        return this.value;
      },
      set x(v: number) {
        this.value = v;
      },
    };
    const player = createPlayer({ clock });
    player.play(to(target, { x: 1, duration: 1000 }));
    clock.moveTo(150);
    expect(() =>
      player.update(() => {
        target.value = 42;
        armed = true;
        throw new Error('from the render');
      })
    ).toThrow('from the render');
    expect(reported.map(String)).toEqual(['Error: from the getter']);
    expect(target.value).not.toBe(42);
    player.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('update(): a getter that throws after a render that returned is thrown, and what the render changed is put back (item 201, round 3)', () => {
  const reported: unknown[] = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
  try {
    const clock = new FakeClock();
    let armed = false;
    const target = {
      value: 0,
      get x() {
        if (armed) {
          armed = false;
          throw new Error('from the getter');
        }
        return this.value;
      },
      set x(v: number) {
        this.value = v;
      },
    };
    const player = createPlayer({ clock });
    player.play(to(target, { x: 1, duration: 1000 }));
    clock.moveTo(150);
    expect(() =>
      player.update(() => {
        target.value = 42;
        armed = true;
      })
    ).toThrow('from the getter');
    expect(reported).toEqual([]);
    expect(target.value).not.toBe(42);
    player.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('update(): a setter that throws in the second write after a render that returned is thrown (item 201, round 3)', () => {
  const reported: unknown[] = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
  try {
    const clock = new FakeClock();
    let armed = false;
    const target = {
      value: 0,
      get x() {
        return this.value;
      },
      set x(v: number) {
        if (armed) {
          armed = false;
          throw new Error('from the setter');
        }
        this.value = v;
      },
    };
    const player = createPlayer({ clock });
    player.play(to(target, { x: 1, duration: 1000 }));
    clock.moveTo(150);
    expect(() =>
      player.update(() => {
        target.value = 42;
        armed = true;
      })
    ).toThrow('from the setter');
    expect(reported).toEqual([]);
    player.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('a setter that throws partway through a write: what the writer records (item 207, round 2)', () => {
  const box = (message: string) => ({
    v: 0,
    armed: false,
    get q() {
      return this.v;
    },
    set q(v: number) {
      if (this.armed) {
        this.armed = false;
        throw new Error(message);
      }
      this.v = v;
    },
  });

  test('a write run from a setter that throws keeps its invalidation after the outer write', () => {
    // B is written before A. A's setter runs a write at 100 and catches
    // its error; in that write B's setter throws before it assigns.
    const program = createProgram();
    const b = box('nested');
    const a = {
      v: 0,
      nest: false,
      get x() {
        return this.v;
      },
      set x(v: number) {
        if (this.nest) {
          this.nest = false;
          b.armed = true;
          try {
            program.write(100);
          } catch {
            // swallowed
          }
        }
        this.v = v;
      },
    };
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(50);
    a.nest = true;
    program.write(150);
    expect([a.v, b.v]).toEqual([0.15, 0.15]);
    program.write(100);
    expect([a.v, b.v]).toEqual([0.1, 0.1]);
  });

  test('a setter that runs restore(), assigns and throws: a later restore() puts its baseline back', () => {
    const program = createProgram();
    let value = 0;
    let armed = false;
    const target = {
      get x() {
        return value;
      },
      set x(v: number) {
        if (armed) {
          armed = false;
          program.restore();
          value = v;
          throw new Error('after the restore');
        }
        value = v;
      },
    };
    program.place(to(target, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.write(50);
    armed = true;
    expect(() => program.write(150)).toThrow('after the restore');
    expect(value).toBe(0.15);
    program.restore();
    expect(value).toBe(0);
  });

  test("a detached target's baseline setter that assigns and throws: the target is rewritten when it comes back", () => {
    const program = createProgram();
    const el = document.createElement('div');
    el.setAttribute('data-value', '0');
    document.body.append(el);
    const setAttribute = el.setAttribute.bind(el);
    let armed = false;
    el.setAttribute = (name: string, v: string) => {
      setAttribute(name, v);
      if (armed && name === 'data-value') {
        armed = false;
        throw new Error('from the baseline');
      }
    };
    try {
      program.place(
        to(el, { 'attr:data-value': 1, duration: 1000, ease: 'linear' }),
        { at: 0 }
      );
      program.write(100);
      expect(el.getAttribute('data-value')).toBe('0.1');
      el.remove();
      armed = true;
      expect(() => program.write(150)).toThrow('from the baseline');
      expect(el.getAttribute('data-value')).toBe('0');
      document.body.append(el);
      program.update(100, () => {}, { inPage: new Set([el]) });
      expect(el.getAttribute('data-value')).toBe('0.1');
      expect(program.check()).toEqual([]);
    } finally {
      el.remove();
    }
  });

  test('a baseline shown from another period is put back again after its setter throws', () => {
    const program = createProgram();
    let value = 0;
    let armed = false;
    const target = {
      get x() {
        return value;
      },
      set x(v: number) {
        if (armed) {
          armed = false;
          throw new Error('from the baseline');
        }
        value = v;
      },
    };
    program.place(
      to(target, { x: 1, duration: 10, ease: 'linear', fill: 'none' }),
      { at: 0 }
    );
    program.write(20);
    program.reset({ at: 30 });
    value = 10;
    program.place(
      to(target, { x: 11, duration: 10, ease: 'linear', fill: 'none' }),
      { at: 40 }
    );
    program.write(60);
    expect(value).toBe(10);
    armed = true;
    expect(() => program.write(20)).toThrow('from the baseline');
    expect(value).toBe(10);
    program.write(20);
    expect(value).toBe(0);
    program.write(60);
    expect(value).toBe(10);
    expect(program.check()).toEqual([]);
  });

  test("a restore() run from a setter sees the outer write's time", () => {
    const draws: number[] = [];
    const program = createProgram({ draw: (t) => draws.push(t) });
    let value = 0;
    let armed = false;
    const target = {
      get x() {
        return value;
      },
      set x(v: number) {
        if (armed) {
          armed = false;
          program.restore();
        }
        value = v;
      },
    };
    program.place(to(target, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.write(50);
    draws.length = 0;
    armed = true;
    program.write(150);
    expect(draws).toEqual([150, 150]);
  });
  const nestedSetup = (assignFirst: boolean) => {
    const program = createProgram();
    const b = {
      v: 0,
      armed: false,
      get q() {
        return this.v;
      },
      set q(v: number) {
        if (assignFirst) this.v = v;
        if (this.armed) {
          this.armed = false;
          throw new Error('nested');
        }
        this.v = v;
      },
    };
    const a = {
      v: 0,
      nest: false,
      get x() {
        return this.v;
      },
      set x(v: number) {
        if (this.nest) {
          this.nest = false;
          b.armed = true;
          try {
            program.write(100);
          } catch {
            // swallowed
          }
        }
        this.v = v;
      },
    };
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    return { program, a, b };
  };

  for (const assignFirst of [true, false]) {
    test(`a write at the same time after a nested setter ${assignFirst ? 'assigned and threw' : 'threw before assigning'} writes again`, () => {
      const { program, a, b } = nestedSetup(assignFirst);
      program.write(50);
      a.nest = true;
      program.write(150);
      program.write(150);
      expect([a.v, b.v]).toEqual([0.15, 0.15]);
      expect(program.check()).toEqual([]);
    });
  }

  test("a write at the same time over a new entry keeps a nested setter's mark", () => {
    const { program, a, b } = nestedSetup(false);
    const c = { y: 0 };
    program.write(50);
    a.nest = true;
    program.write(150);
    program.place(to(c, { y: 1, duration: 1000, ease: 'linear' }), { at: 150 });
    program.write(150);
    program.write(100);
    expect([a.v, b.v]).toEqual([0.1, 0.1]);
    expect(program.check()).toEqual([]);
  });

  test('a mark a setter makes on a target the write does not sample is kept', () => {
    const program = createProgram();
    const c = { y: 0 };
    let edit = false;
    const a = {
      v: 0,
      get x() {
        return this.v;
      },
      set x(v: number) {
        if (edit) {
          edit = false;
          c.y = 7;
          program.invalidate(c);
        }
        this.v = v;
      },
    };
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(c, { y: 1, duration: 10, ease: 'linear', fill: 'none' }), {
      at: 200,
    });
    program.write(250);
    expect(c.y).toBe(0);
    edit = true;
    program.write(100);
    expect(c.y).toBe(7);
    program.write(300);
    expect(c.y).toBe(0);
  });

  test("a snapshot's baseline put back by a setter that assigns and throws is rewritten", () => {
    const program = createProgram();
    let value = 0;
    let armed = false;
    const target = {
      get x() {
        return value;
      },
      set x(v: number) {
        value = v;
        if (armed) {
          armed = false;
          throw new Error('from the baseline');
        }
      },
    };
    program.place(
      to(target, { x: 1, duration: 10, ease: 'linear', fill: 'none' }),
      { at: 0 }
    );
    program.write(20);
    const snap = program.core.snapshot();
    program.reset({ at: 30 });
    value = 10;
    program.place(
      to(target, { x: 11, duration: 10, ease: 'linear', fill: 'none' }),
      { at: 40 }
    );
    program.write(60);
    armed = true;
    expect(() => program.core.putBack(snap)).toThrow('from the baseline');
    program.write(60);
    expect(value).toBe(10);
  });
  test('a mark a write run from sampling leaves on a target the write does not cover is kept', () => {
    const program = createProgram();
    let value = 0;
    let armed = false;
    let sampling = false;
    const b = {
      get x() {
        return value;
      },
      set x(v: number) {
        if (armed) {
          armed = false;
          throw new Error('nested');
        }
        value = v;
      },
    };
    const el = document.createElement('div');
    el.setAttribute('data-x', '0');
    document.body.append(el);
    Object.defineProperty(el, 'isConnected', {
      get() {
        if (sampling) {
          sampling = false;
          armed = true;
          try {
            program.write(100);
          } catch {
            // swallowed
          }
        }
        return document.body.contains(el);
      },
    });
    try {
      program.place(to(b, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
      program.write(150);
      expect(value).toBe(0.15);
      program.place(
        to(el, { 'attr:data-x': 1, duration: 1000, ease: 'linear' }),
        { at: 150 }
      );
      sampling = true;
      program.write(150);
      program.write(100);
      expect(value).toBe(0.1);
      expect(program.check()).toEqual([]);
    } finally {
      el.remove();
    }
  });
  test('a mark sampling makes on a target a full write does not cover is kept', () => {
    const program = createProgram();
    const c = { y: 0 };
    let sampling = false;
    const el = document.createElement('div');
    el.setAttribute('data-x', '0');
    document.body.append(el);
    Object.defineProperty(el, 'isConnected', {
      get() {
        if (sampling) {
          sampling = false;
          c.y = 7;
          program.invalidate(c);
        }
        return document.body.contains(el);
      },
    });
    try {
      program.place(
        to(el, { 'attr:data-x': 1, duration: 1000, ease: 'linear' }),
        { at: 0 }
      );
      program.place(
        to(c, { y: 1, duration: 10, ease: 'linear', fill: 'none' }),
        { at: 200 }
      );
      program.write(250);
      expect(c.y).toBe(0);
      sampling = true;
      program.write(100);
      expect(sampling).toBe(false);
      expect(c.y).toBe(7);
      program.write(300);
      expect(c.y).toBe(0);
      expect(program.check()).toEqual([]);
    } finally {
      el.remove();
    }
  });
});

describe("a setter that throws partway through a write: the write's time holds (item 207)", () => {
  // A plays x and B q, 0→1000, on targets written in that order; B's setter
  // throws once, while armed. At 150 a write throws there, after A is
  // written at 150: the page is partly at 150, so no entry may go before
  // it. On 1e1949c a cancel at 100 was appended, and a frame's write that
  // threw left a cancel at 150 allowed.
  for (const by of ['write()', 'a frame at 150'] as const)
    test(by, async () => {
      await bothHeaps(async () => {
        const clock = new FakeClock();
        const player = createPlayer({ clock });
        const a = { x: 0 };
        const b = throwingBox('from the setter');
        const pa = player.play(to(a, { x: 1, duration: 1000, ease: 'linear' }));
        player.play(to(b, { q: 1, duration: 1000, ease: 'linear' }));
        await flush();
        clock.moveTo(150);
        b.armed = true;
        if (by === 'write()')
          expect(() => player.write()).toThrow('from the setter');
        else {
          expect(() => clock.frameOnly(150)).toThrow('from the setter');
          clock.paint();
        }
        expect(a.x).toBe(0.15);
        const at = by === 'write()' ? 100 : 150;
        expect(() => pa.cancel({ at })).toThrow(
          `cancel: at ${at} is not allowed`
        );
        expect(() => player.reset({ at })).toThrow(
          `reset: at ${at} is not allowed`
        );
        expect(pa.state).toBe('running');
        player.dispose();
      });
    });

  test('a program: the core keeps no record of the write that threw, so a write at the earlier time writes again', () => {
    const program = createProgram();
    const a = { x: 0 };
    const b = throwingBox('from the setter');
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(100);
    expect([a.x, b.v]).toEqual([0.1, 0.1]);
    b.armed = true;
    expect(() => program.write(150)).toThrow('from the setter');
    expect([a.x, b.v]).toEqual([0.15, 0.1]);
    // On 1e1949c the record of the write at 100 stood, and this wrote
    // nothing: x stayed at 0.15.
    program.write(100);
    expect([a.x, b.v]).toEqual([0.1, 0.1]);
  });

  // A's setter runs a write at 100 the first time it is called while
  // `nest` is set; B's setter throws on its next call after that. The write
  // run from A's setter leaves the core a record of its own time; on the
  // first round of fixes it stood after the outer write threw, and a write
  // at that time wrote nothing: x kept the outer write's 0.15.
  function nestedPair(write: () => void) {
    const a = {
      v: 0,
      nest: false,
      get x() {
        return this.v;
      },
      set x(v: number) {
        if (this.nest) {
          this.nest = false;
          write();
          b.armed = true;
        }
        this.v = v;
      },
    };
    const b = throwingBox('from the outer setter');
    return { a, b };
  }

  test('a program: a write run from a setter leaves no record once the outer write throws', async () => {
    await bothHeaps(async () => {
      const program = createProgram();
      const { a, b } = nestedPair(() => program.write(100));
      program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
      program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
      program.write(50);
      a.nest = true;
      expect(() => program.write(150)).toThrow('from the outer setter');
      expect([a.v, b.v]).toEqual([0.15, 0.1]);
      program.write(100);
      expect([a.v, b.v]).toEqual([0.1, 0.1]);
    });
  });

  test('a player: a write run from a setter in a frame leaves no record once the frame throws', async () => {
    await bothHeaps(async () => {
      const clock = new FakeClock();
      clock.next = (t) => t + 10;
      const player = createPlayer({ clock });
      const { a, b } = nestedPair(() => player.write());
      player.play(to(a, { x: 1, duration: 1000, ease: 'linear' }));
      player.play(to(b, { q: 1, duration: 1000, ease: 'linear' }));
      await flush();
      clock.moveTo(50);
      player.write();
      clock.moveTo(150);
      a.nest = true;
      // The write run from A's setter is at 160, after the frame at 150.
      expect(() => clock.frameOnly(150)).toThrow('from the outer setter');
      clock.paint();
      expect([a.v, b.v]).toEqual([0.15, 0.16]);
      player.write();
      expect([a.v, b.v]).toEqual([0.16, 0.16]);
      player.dispose();
    });
  });

  /** A box whose setter assigns, then throws once while armed. */
  function assigningBox(message: string) {
    return {
      v: 0,
      armed: false,
      get q() {
        return this.v;
      },
      set q(v: number) {
        this.v = v;
        if (this.armed) {
          this.armed = false;
          throw new Error(message);
        }
      },
    };
  }

  // The writer's record of a channel whose setter assigned and then threw:
  // on the first round of fixes it kept the value from before, so a write
  // of that value skipped the channel, and a first write left no record
  // for restore() to put back.
  test("a setter that assigns and then throws: a write of the channel's earlier value writes it again", () => {
    const program = createProgram();
    const a = { x: 0 };
    const b = assigningBox('after assigning');
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(100);
    b.armed = true;
    expect(() => program.write(150)).toThrow('after assigning');
    expect([a.x, b.v]).toEqual([0.15, 0.15]);
    program.write(100);
    expect([a.x, b.v]).toEqual([0.1, 0.1]);
    expect(program.check()).toEqual([]);
  });

  // Counted as written before the setter runs: one that throws before it
  // assigns leaves the page as it was, so the channel is written again.
  test('a setter that throws before it assigns: a write at the same time writes it', () => {
    const program = createProgram();
    const b = throwingBox('before assigning');
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(100);
    b.armed = true;
    expect(() => program.write(150)).toThrow('before assigning');
    expect(b.v).toBe(0.1);
    program.write(150);
    expect(b.v).toBe(0.15);
    expect(program.check()).toEqual([]);
  });

  test('a first write whose setter assigns and then throws: restore() puts the baseline back', () => {
    const program = createProgram();
    const b = assigningBox('after assigning');
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    b.armed = true;
    expect(() => program.write(100)).toThrow('after assigning');
    expect(b.v).toBe(0.1);
    program.restore();
    expect(b.v).toBe(0);
  });

  // The writer puts a baseline back where the sample has none: a channel
  // after its end with fill: 'none', or one not yet placed at the time.
  for (const by of ["fill: 'none'", 'not yet placed'] as const)
    test(`a setter that puts its baseline back and then throws (${by}): a write of its earlier value writes it again`, () => {
      const program = createProgram();
      const b = assigningBox('after the baseline');
      const [shown, back] = by === 'not yet placed' ? [200, 50] : [5, 20];
      if (by === 'not yet placed')
        program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), {
          at: 100,
        });
      else
        program.place(
          to(b, { q: 1, duration: 10, ease: 'linear', fill: 'none' }),
          { at: 0 }
        );
      program.write(shown);
      const value = b.v;
      expect(value).not.toBe(0);
      b.armed = true;
      expect(() => program.write(back)).toThrow('after the baseline');
      expect(b.v).toBe(0);
      program.write(shown);
      expect(b.v).toBe(value);
    });

  // restore() puts A back, then B, whose setter assigns and throws. On the
  // first round of fixes the writer kept both records and the core its
  // record of the write at 100: a write at 100 wrote nothing.
  test('a restore whose setter assigns and then throws: a write at the last time writes every target again', () => {
    const program = createProgram();
    const a = { x: 0 };
    const b = assigningBox('from the restore');
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(100);
    b.armed = true;
    expect(() => program.restore()).toThrow('from the restore');
    expect([a.x, b.v]).toEqual([0, 0]);
    program.write(100);
    expect([a.x, b.v]).toEqual([0.1, 0.1]);
  });

  // A frame at 150 writes x 0.15. A command in its window writes x, and the
  // window's put-back of the frame's 0.15 assigns and throws: the next
  // write shows what the command left. A reset puts x's baseline back; on
  // the first round of fixes the writer had no record of the 0.15, and the
  // next write left it on the page. A cancel just after 150 holds x at its
  // value there; the writer counted that value as still on the page, and
  // the next write left the 0.15.
  for (const command of ['a reset', 'a cancel'] as const)
    test(`a setter that assigns and then throws as a frame's window is put back, after ${command}: the next write shows the command's value`, async () => {
      await bothHeaps(async () => {
        const clock = new FakeClock();
        const player = createPlayer({ clock });
        const sets: number[] = [];
        const a = {
          v: 0,
          get x() {
            return this.v;
          },
          set x(v: number) {
            this.v = v;
            sets.push(v);
            if (sets.length === 3) throw new Error('from the put-back');
          },
        };
        const pa = player.play(to(a, { x: 1, duration: 1000, ease: 'linear' }));
        await flush();
        clock.moveTo(150);
        sets.length = 0;
        clock.frameOnly(150);
        expect(sets).toEqual([0.15]);
        expect(() =>
          command === 'a reset' ? player.reset() : pa.cancel()
        ).toThrow('from the put-back');
        const shown = sets[1];
        expect(shown).toSatisfy((v: number) =>
          command === 'a reset' ? v === 0 : v > 0.15 && v < 0.16
        );
        expect(sets.slice(2)).toEqual([0.15]);
        clock.paint();
        clock.moveTo(160);
        player.write();
        expect(a.v).toBe(shown);
        player.dispose();
      });
    });

  // A program's restore() draws at its last written time. The write at 150
  // is that time when a setter stops it partway, and when a setter runs a
  // write at 100 within it. On the first round of fixes the write run from
  // the setter set it to 100; before item 207 a write that threw left the
  // time before it, 50.
  for (const by of ['a setter that throws', 'a write run from a setter'])
    test(`a program's last written time after ${by} is the outer write's`, () => {
      const draws: number[] = [];
      const program = createProgram({ draw: (t) => draws.push(t) });
      const a = {
        v: 0,
        nest: false,
        get x() {
          return this.v;
        },
        set x(v: number) {
          if (this.nest) {
            this.nest = false;
            program.write(100);
          }
          this.v = v;
        },
      };
      const b = throwingBox('from the setter');
      program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
      program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
      program.write(50);
      if (by === 'a setter that throws') {
        b.armed = true;
        expect(() => program.write(150)).toThrow('from the setter');
      } else {
        a.nest = true;
        program.write(150);
      }
      draws.length = 0;
      program.restore();
      expect(draws).toEqual([150]);
    });
});

describe('update(): a throw from a settlement in its first write cuts neither the render nor the second write short (item 205)', () => {
  // A plays x 0→100 and B q 0→1000; the clock moves to 150 with no timer
  // run, and the cancellation of A's timer throws. The first write has
  // written the targets when A settles, so the render runs and the second
  // write puts back what it changed; then the cancellation's error is
  // thrown. On 1e1949c the update threw after the first write's draw, and
  // the render never ran.
  for (const renderThrows of [false, true])
    test(
      renderThrows ? 'a render that throws too' : 'a render that returns',
      async () => {
        await reporting(async (reported) => {
          await bothHeaps(async () => {
            reported.length = 0;
            const { clock, player, hooks, out, play, states } = hookedPlayer();
            const box = throwingBox('unused');
            play('A', 'x', 100);
            player.play(to(box, { q: 1, duration: 1000, ease: 'linear' }));
            await flush();
            clock.moveTo(150);
            out.length = 0;
            hooks.set(100, () => {
              throw new Error('from the cancellation of A');
            });
            attempt(out, 'update', () =>
              player.update(() => {
                out.push('render');
                box.v = 0.5;
                if (renderThrows) throw new Error('from the render');
              })
            );
            out.push(`q ${box.q}`, states());
            await flush();
            player.dispose();
            expect(out).toEqual([
              'hook at 100',
              'draw 150',
              'render',
              'draw 150',
              'update throws Error: from the cancellation of A',
              'q 0.15',
              'A ended to 100',
              'A ended',
            ]);
            expect(reported.map(String)).toEqual(
              renderThrows ? ['Error: from the render'] : []
            );
          });
        });
      }
    );

  // Nothing is reported: the update throws the settlement's error before
  // its check that the player is disposed, which would throw there too and
  // have its error reported.
  test('a settlement that disposes the player and throws: the update throws its error, and the render does not run', async () => {
    await reporting(async (reported) => {
      await bothHeaps(async () => {
        reported.length = 0;
        const { clock, player, hooks, out, play } = hookedPlayer();
        play('A', 'x', 100);
        play('B', 'y', 1000);
        await flush();
        clock.moveTo(150);
        out.length = 0;
        hooks.set(100, () => {
          player.dispose();
          throw new Error('from the cancellation of A');
        });
        attempt(out, 'update', () =>
          player.update(() => {
            out.push('render');
          })
        );
        await flush();
        expect(out).toEqual([
          'hook at 100',
          'update throws Error: from the cancellation of A',
          'B cancelled',
          'A ended',
        ]);
        expect(reported).toEqual([]);
      });
    });
  });
});

describe('update(): a getter that throws in the reads after the render leaves no target the render put back unwritten (item 206)', () => {
  /** A program, or a player whose clock moves to each update's time. */
  function host(mode: 'program' | 'player') {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const program = createProgram();
    return {
      place: (anim: Parameters<typeof program.place>[0]) =>
        mode === 'program' ? program.place(anim, { at: 0 }) : player.play(anim),
      write: (t: number) => {
        if (mode === 'program') return program.write(t);
        clock.moveTo(t);
        player.write();
      },
      update: (t: number, render: () => void) => {
        if (mode === 'program') return program.update(t, render);
        clock.moveTo(t);
        return player.update(render);
      },
      core: () => (mode === 'program' ? program : player).core,
      dispose: () => player.dispose(),
    };
  }

  for (const mode of ['program', 'player'] as const)
    for (const renderThrows of [false, true]) {
      const name = `${mode}, a render that ${renderThrows ? 'throws' : 'returns'}`;

      // An element whose opacity plays 1→0 over 1000 is taken out of the
      // page and made dormant by a write at 120; at 150 a render puts it
      // back with 0.9, and a getter of another, awake target then throws.
      // On 1e1949c the element stayed dormant and the second write skipped
      // it: 0.9, not the sampled 0.85.
      test(`a getter of an awake target: ${name}`, () => {
        const reported: unknown[] = [];
        vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
        const h = host(mode);
        const el = document.createElement('div');
        document.body.append(el);
        try {
          let armed = false;
          let backing = 0;
          const bad = {
            get x() {
              if (armed) {
                armed = false;
                throw new Error('from the getter');
              }
              return backing;
            },
            set x(v: number) {
              backing = v;
            },
          };
          h.place(to(bad, { x: 1, duration: 1000, ease: 'linear' }));
          h.place(
            fromTo(
              el,
              { opacity: 1 },
              { opacity: 0, duration: 1000, ease: 'linear' }
            )
          );
          h.write(100);
          el.remove();
          h.write(120);
          expect(h.core().period.dormant.has(el)).toBe(true);
          expect(() =>
            h.update(150, () => {
              document.body.append(el);
              el.style.opacity = '0.9';
              backing = 42;
              armed = true;
              if (renderThrows) throw new Error('from the render');
            })
          ).toThrow(renderThrows ? 'from the render' : 'from the getter');
          expect(reported.map(String)).toEqual(
            renderThrows ? ['Error: from the getter'] : []
          );
          expect([el.style.opacity, backing]).toEqual(['0.85', 0.15]);
          expect(h.core().period.dormant.has(el)).toBe(false);
        } finally {
          h.dispose();
          el.remove();
          vi.unstubAllGlobals();
        }
      });

      // An element's opacity plays 0.2→0.8 over 10 with fill: 'none'; an
      // update at 20 takes it out of the page, so it is dormant. At 30 a
      // render puts it back with 0.9, and the read of its own style then
      // throws. On 1e1949c the fallback rewrote only the targets awake
      // before the render: it kept 0.9, not its 0.2 baseline.
      test(`a getter of a woken target: ${name}`, () => {
        const reported: unknown[] = [];
        vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
        const h = host(mode);
        const el = document.createElement('div');
        el.style.opacity = '0.2';
        document.body.append(el);
        try {
          h.place(
            fromTo(
              el,
              { opacity: 0.2 },
              { opacity: 0.8, duration: 10, ease: 'linear', fill: 'none' }
            )
          );
          h.update(20, () => el.remove());
          expect(h.core().period.dormant.has(el)).toBe(true);
          let armed = false;
          const get = el.style.getPropertyValue.bind(el.style);
          el.style.getPropertyValue = (prop: string) => {
            if (armed) {
              armed = false;
              throw new Error('from the woken getter');
            }
            return get(prop);
          };
          expect(() =>
            h.update(30, () => {
              document.body.append(el);
              el.style.opacity = '0.9';
              armed = true;
              if (renderThrows) throw new Error('from the render');
            })
          ).toThrow(renderThrows ? 'from the render' : 'from the woken getter');
          expect(reported.map(String)).toEqual(
            renderThrows ? ['Error: from the woken getter'] : []
          );
          expect(el.style.opacity).toBe('0.2');
        } finally {
          h.dispose();
          el.remove();
          vi.unstubAllGlobals();
        }
      });

      // Two elements' opacity plays 0.2→0.8 over 10 with fill: 'none', and
      // a box's x 0→1 over 1000; a write at 20 finds both elements out of
      // the page, so they are dormant. At 30 a render puts both back with
      // 0.9 and sets x to 42, and the first element's isConnected getter
      // then throws, while the update looks for the dormant targets the
      // render put back. That throw is handled as a getter's after the
      // render: every owned target is rewritten whole, and so is every
      // dormant one, since which the render put back is unknown. On the
      // first round of fixes the throw cut the update short: x kept 42,
      // and a render's error was replaced by the getter's.
      test(`a dormant element's isConnected getter: ${name}`, () => {
        const reported: unknown[] = [];
        vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
        const h = host(mode);
        const els = [0, 1].map(() => {
          const el = document.createElement('div');
          el.style.opacity = '0.2';
          document.body.append(el);
          return el;
        });
        let armed = false;
        Object.defineProperty(els[0], 'isConnected', {
          get() {
            if (armed) {
              armed = false;
              throw new Error('from isConnected');
            }
            return document.body.contains(els[0]!);
          },
        });
        const box = { x: 0 };
        try {
          h.place(to(box, { x: 1, duration: 1000, ease: 'linear' }));
          for (const el of els)
            h.place(
              fromTo(
                el,
                { opacity: 0.2 },
                { opacity: 0.8, duration: 10, ease: 'linear', fill: 'none' }
              )
            );
          h.write(10);
          for (const el of els) el.remove();
          h.write(20);
          expect(els.map((el) => h.core().period.dormant.has(el))).toEqual([
            true,
            true,
          ]);
          expect(() =>
            h.update(30, () => {
              for (const el of els) {
                document.body.append(el);
                el.style.opacity = '0.9';
              }
              box.x = 42;
              armed = true;
              if (renderThrows) throw new Error('from the render');
            })
          ).toThrow(renderThrows ? 'from the render' : 'from isConnected');
          expect(reported.map(String)).toEqual(
            renderThrows ? ['Error: from isConnected'] : []
          );
          expect([box.x, ...els.map((el) => el.style.opacity)]).toEqual([
            0.03,
            '0.2',
            '0.2',
          ]);
        } finally {
          h.dispose();
          for (const el of els) el.remove();
          vi.unstubAllGlobals();
        }
      });
    }
});

describe("after a command that threw before it acted, a frame or a timer writes no earlier than the time a playback settled 'ended' at (item 208)", () => {
  // A plays 0→100, B 0→120 and C 0→1000; the clock moves to 150 with no
  // timer run. C.cancel() settles A and B 'ended' at 150, and A's
  // cancellation throws before the cancel acts: nothing is written or
  // appended. On 1e1949c a frame stamped 110 then wrote at 110, and a reset
  // in its window landed at 110.00000000000001, before B's end, with B
  // 'ended' to 120.
  test('a frame stamped 110, and a reset in its window', async () => {
    await bothHeaps(async () => {
      const { clock, player, hooks, out, play, states, entries } =
        hookedPlayer();
      player.on('frame', (f) => out.push(`frame ${f.time}`));
      play('A', 'x', 100);
      play('B', 'y', 120);
      const c = play('C', 'z', 1000);
      await flush();
      clock.moveTo(150);
      out.length = 0;
      hooks.set(100, () => {
        throw new Error('the cancellation of A');
      });
      attempt(out, 'cancel C', () => c.cancel());
      clock.frameOnly(110);
      attempt(out, 'reset', () => player.reset());
      clock.paint();
      out.push(states(), entries());
      await flush();
      player.dispose();
      expect(out).toEqual([
        'hook at 100',
        'cancel C throws Error: the cancellation of A',
        'draw 150',
        'draw 150.00000000000003',
        'draw 150',
        'reset returns',
        'frame 150',
        'A ended to 100, B ended to 120, C cancelled to 150.00000000000003',
        'entries reset@150.00000000000003',
        'C cancelled',
        'A ended',
        'B ended',
      ]);
    });
  });

  // The same, on a clock whose cancellation of A's timer throws before it
  // cancels: that timer still runs at 100. On 1e1949c it wrote and drew at
  // 100, after A and B had settled 'ended' at 150.
  test("the timer of a playback that settled 'ended'", async () => {
    await bothHeaps(async () => {
      const clock = new FakeClock();
      const timeout = clock.timeout.bind(clock);
      let armed = false;
      clock.timeout = (at, cb) => {
        const cancel = timeout(at, cb);
        return () => {
          if (armed && at === 100) {
            armed = false;
            throw new Error('the cancellation of A');
          }
          cancel();
        };
      };
      const out: string[] = [];
      const player = createPlayer({
        clock,
        draw: (t) => out.push(`draw ${t}`),
      });
      const box = { x: 0, y: 0, z: 0 };
      const a = player.play(to(box, { x: 1, duration: 100 }));
      const b = player.play(to(box, { y: 1, duration: 120 }));
      const c = player.play(to(box, { z: 1, duration: 1000 }));
      await flush();
      clock.moveTo(150);
      out.length = 0;
      armed = true;
      attempt(out, 'cancel C', () => c.cancel());
      clock.advance(150);
      out.push(
        [a, b, c].map((pb) => `${pb.state} to ${pb.end}`).join(', '),
        `x ${box.x}, y ${box.y}`
      );
      player.dispose();
      expect(out).toEqual([
        'cancel C throws Error: the cancellation of A',
        'draw 150',
        'ended to 100, ended to 120, running to 1000',
        'x 1, y 1',
      ]);
    });
  });
});
