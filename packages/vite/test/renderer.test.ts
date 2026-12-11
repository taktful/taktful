import { describe, expect, it } from 'vitest';
import { manualClock } from '../src/renderer.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taktful with a shader graphic: the manual clock's advance() runs the
// afterFrame callbacks at their boundary, also when painted throws, and awaits
// painted's promise after them, before the next step (on main a throw in
// painted skipped afterFrame).

describe('manualClock().advance()', () => {
  it('runs painted after the frame callbacks and before afterFrame (a GLSL graphic)', async () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.frame((t) => {
      log.push(`frame ${t}`);
      clock.afterFrame(() => log.push(`afterFrame ${t}`));
    });
    await clock.advance(40, (t) => {
      log.push(`painted ${t}`);
    });
    expect(log).toEqual([
      'frame 20',
      'painted 20',
      'afterFrame 20',
      'frame 40',
      'painted 40',
      'afterFrame 40',
    ]);
  });

  it('does not await a painted that returns nothing: a timer a microtask of frame 20 sets runs after frame 40', async () => {
    for (const painted of [() => {}, undefined]) {
      const clock = manualClock();
      let value = 'original';
      const seen: string[] = [];
      clock.frame((t) => {
        seen.push(`${t}: ${value}`);
        if (t === 20) {
          queueMicrotask(() => setTimeout(() => (value = 'updated'), 0));
        }
      });
      await clock.advance(40, painted);
      expect(seen).toEqual(['20: original', '40: original']);
    }
  });

  it('runs afterFrame also when painted throws, and rejects with the throw', async () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.frame((t) => clock.afterFrame(() => log.push(`afterFrame ${t}`)));
    const thrown = new Error(
      'frame(): a canvas does not show its current frame'
    );
    await expect(
      clock.advance(40, () => {
        throw thrown;
      })
    ).rejects.toBe(thrown);
    expect(log).toEqual(['afterFrame 20']);
  });

  it("awaits painted's promise after afterFrame, before the next step; a rejection rejects advance()", async () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.frame((t) => {
      log.push(`frame ${t}`);
      clock.afterFrame(() => log.push(`afterFrame ${t}`));
    });
    let release!: () => void;
    const advancing = clock.advance(40, (t) => {
      log.push(`painted ${t}`);
      if (t === 20) {
        return new Promise<void>((resolve) => {
          release = () => {
            log.push('verdicts 20');
            resolve();
          };
        });
      }
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(log).toEqual(['frame 20', 'painted 20', 'afterFrame 20']);
    release();
    await advancing;
    expect(log.slice(3)).toEqual([
      'verdicts 20',
      'frame 40',
      'painted 40',
      'afterFrame 40',
    ]);

    const late = new Error(
      'frame(): a canvas does not show its current frame: late'
    );
    const other = manualClock();
    await expect(other.advance(20, () => Promise.reject(late))).rejects.toBe(
      late
    );
  });
  describe('when an afterFrame callback throws', () => {
    const watchUnhandled = () => {
      const unhandled: unknown[] = [];
      const listener = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', listener);
      return {
        unhandled,
        stop: () => process.off('unhandledRejection', listener),
      };
    };
    const thrower = (clock: ReturnType<typeof manualClock>) => {
      const callbackError = new Error('afterFrame: the callback broke');
      clock.frame(() =>
        clock.afterFrame(() => {
          throw callbackError;
        })
      );
      return callbackError;
    };

    it("still observes painted's promise, and rejects with an AggregateError of the draw's failure and the callback's", async () => {
      const watch = watchUnhandled();
      try {
        const clock = manualClock();
        const callbackError = thrower(clock);
        const drawError = new Error(
          'frame(): a canvas does not show its current frame: late'
        );
        const e = await clock
          .advance(20, () => Promise.reject(drawError))
          .then(
            () => null,
            (x: unknown) => x as AggregateError
          );
        expect(e).toBeInstanceOf(AggregateError);
        expect(e?.errors).toEqual([drawError, callbackError]);
        expect(e?.message).toBe(
          'frame(): a canvas does not show its current frame: late (an afterFrame callback threw as well: afterFrame: the callback broke)'
        );
        await new Promise((r) => setTimeout(r, 10));
        expect(watch.unhandled).toEqual([]);
      } finally {
        watch.stop();
      }
    });

    it('rejects with both also when painted threw, and with the callback alone when the draw succeeded', async () => {
      const clock = manualClock();
      const callbackError = thrower(clock);
      const drawError = new Error('frame(): a canvas does not show its frame');
      const e = await clock
        .advance(20, () => {
          throw drawError;
        })
        .then(
          () => null,
          (x: unknown) => x as AggregateError
        );
      expect(e?.errors).toEqual([drawError, callbackError]);

      const other = manualClock();
      const alone = thrower(other);
      await expect(other.advance(20, () => Promise.resolve())).rejects.toBe(
        alone
      );
      const plain = manualClock();
      const nothing = thrower(plain);
      await expect(plain.advance(20, () => {})).rejects.toBe(nothing);
    });
  });

  it('treats only a promise as one: a painted that returns a number (a push) is not awaited, and a callback throw keeps its own error', async () => {
    const clock = manualClock();
    let value = 'original';
    const seen: string[] = [];
    const samples: number[] = [];
    clock.frame((t) => {
      seen.push(`${t}: ${value}`);
      if (t === 20) {
        queueMicrotask(() => setTimeout(() => (value = 'updated'), 0));
      }
    });
    const painted: (t: number) => void = (t) => samples.push(t);
    await clock.advance(40, painted);
    expect(seen).toEqual(['20: original', '40: original']);

    const throwing = manualClock();
    const thrown = new Error('afterFrame');
    throwing.frame(() =>
      throwing.afterFrame(() => {
        throw thrown;
      })
    );
    await expect(throwing.advance(20, painted)).rejects.toBe(thrown);
  });

  it('runs every afterFrame callback when one throws, so a later one can settle the read, and rejects with the first throw', async () => {
    const clock = manualClock();
    const thrown = new Error('first callback');
    let settle!: () => void;
    const read = new Promise<void>((resolve) => (settle = resolve));
    const log: string[] = [];
    clock.frame(() => {
      clock.afterFrame(() => {
        log.push('first');
        throw thrown;
      });
      clock.afterFrame(() => {
        log.push('second');
        settle();
      });
    });
    await expect(clock.advance(20, () => read)).rejects.toBe(thrown);
    expect(log).toEqual(['first', 'second']);
  });

  it("builds the combined message also when an error's message cannot be read", async () => {
    const clock = manualClock();
    const draw = new Error('draw');
    Object.defineProperty(draw, 'message', {
      get() {
        throw new Error('no message');
      },
    });
    const callback = new Error('callback');
    clock.frame(() =>
      clock.afterFrame(() => {
        throw callback;
      })
    );
    const rejected = await clock
      .advance(20, () => {
        throw draw;
      })
      .then(
        () => undefined,
        (e: unknown) => e
      );
    expect(rejected).toBeInstanceOf(AggregateError);
    expect((rejected as AggregateError).errors).toEqual([draw, callback]);
    expect((rejected as AggregateError).message).toBe(
      'a thrown object whose message cannot be read (an afterFrame callback threw as well: callback)'
    );
  });

  it('keeps the first afterFrame throw when two callbacks throw', async () => {
    const clock = manualClock();
    const first = new Error('first');
    const second = new Error('second');
    clock.frame(() => {
      clock.afterFrame(() => {
        throw first;
      });
      clock.afterFrame(() => {
        throw second;
      });
    });
    await expect(clock.advance(20)).rejects.toBe(first);
  });

  it("looks at painted's return only after the callbacks: a rejected promise whose then getter throws while the frame is open rejects with the draw's error, observed", async () => {
    const clock = manualClock();
    let open = false;
    clock.frame(() => {
      open = true;
      clock.afterFrame(() => (open = false));
    });
    const drawError = new Error('draw');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(
        clock.advance(20, () => {
          const read = Promise.reject(drawError);
          Object.defineProperty(read, 'then', {
            get() {
              if (open) throw new Error('then read while the frame is open');
              return Promise.prototype.then;
            },
          });
          return read;
        })
      ).rejects.toBe(drawError);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not await a thenable that is not a promise: its then is never read', async () => {
    const clock = manualClock();
    let reads = 0;
    const thenable = {
      get then() {
        reads++;
        return () => {};
      },
    };
    await clock.advance(40, () => thenable as unknown as Promise<void>);
    expect(reads).toBe(0);
  });

  it("observes a rejected Promise subclass whose then getter throws through Promise.prototype.then: advance() rejects with the draw's error, also beside a callback throw, with no unhandled rejection", async () => {
    class Read extends Promise<void> {}
    const drawError = new Error('draw');
    const callbackError = new Error('callback');
    const make = () => {
      const read = Read.reject(drawError) as Read;
      Object.defineProperty(read, 'then', {
        get() {
          throw new Error('then read');
        },
      });
      return read;
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(manualClock().advance(20, make)).rejects.toBe(drawError);
      const clock = manualClock();
      clock.frame(() =>
        clock.afterFrame(() => {
          throw callbackError;
        })
      );
      const rejected = await clock.advance(20, make).then(
        () => undefined,
        (e: unknown) => e
      );
      expect((rejected as AggregateError).errors).toEqual([
        drawError,
        callbackError,
      ]);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it("keeps a callback's throw when the promise check itself throws (a proxy whose getPrototypeOf throws)", async () => {
    const clock = manualClock();
    const callbackError = new Error('callback');
    const trapError = new Error('trap');
    clock.frame(() =>
      clock.afterFrame(() => {
        throw callbackError;
      })
    );
    const proxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw trapError;
        },
      }
    );
    const rejected = await clock
      .advance(20, () => proxy as unknown as Promise<void>)
      .then(
        () => undefined,
        (e: unknown) => e
      );
    expect((rejected as AggregateError).errors).toEqual([
      trapError,
      callbackError,
    ]);
  });

  it('awaits an ordinary promise as it is, with no microtask added: a timer an afterFrame callback sets one microtask deep runs after the next frame', async () => {
    const clock = manualClock();
    let value = 'original';
    const seen: string[] = [];
    clock.frame((t) => {
      seen.push(`${t}: ${value}`);
      if (t === 20) {
        clock.afterFrame(() => {
          void Promise.resolve()
            .then(() => {})
            .then(() => setTimeout(() => (value = 'updated'), 0));
        });
      }
    });
    await clock.advance(40, () => Promise.resolve());
    expect(seen).toEqual(['20: original', '40: original']);
  });
});

// Issue 1, item 95: holdFrame stops before the frame at `to`, so a call made
// then is drawn in it, as export draws an action at its time.
describe('manualClock().advance(to, painted, { holdFrame: true })', () => {
  it('runs the timers due at `to`, holds its frame, and paints it first on the next advance(), after a call made in between', async () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.frame((t) => log.push(`frame ${t}`));
    clock.timeout(40, () => log.push(`timer ${clock.now()}`));
    await clock.advance(40, (t) => void log.push(`painted ${t}`), {
      holdFrame: true,
    });
    expect(clock.now()).toBe(40);
    log.push('call');
    await clock.advance(60, (t) => void log.push(`painted ${t}`));
    expect(log).toEqual([
      'frame 20',
      'painted 20',
      'timer 40',
      'call',
      'frame 40',
      'painted 40',
      'frame 60',
      'painted 60',
    ]);
  });

  it('a timer set at the held time runs before the held frame', async () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.frame((t) => log.push(`frame ${t}`));
    await clock.advance(20, undefined, { holdFrame: true });
    clock.timeout(20, () => log.push(`timer ${clock.now()}`));
    await clock.advance(20);
    expect(log).toEqual(['timer 20', 'frame 20']);
  });

  it('holds the frame again at the same time, and holds nothing at a time off the grid', async () => {
    const clock = manualClock();
    const times: number[] = [];
    const painted = (t: number) => void times.push(t);
    await clock.advance(20, painted, { holdFrame: true });
    await clock.advance(20, painted, { holdFrame: true });
    expect(times).toEqual([]);
    await clock.advance(30, painted, { holdFrame: true });
    expect(times).toEqual([20]);
    await clock.advance(40, painted);
    expect(times).toEqual([20, 40]);
  });
});

// Issue 1, item 12: the frame interval a test mounts with.
describe('realTime', () => {
  it("manualClock() says realTime: false, so a media target seeks each frame on it (tempo's Clock.realTime)", () => {
    expect(manualClock().realTime).toBe(false);
  });

  it("the soak's clock, which runs faster than real time, says realTime: false too", () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/soak.ts', import.meta.url)),
      'utf8'
    );
    const clock = source.slice(source.indexOf('const fastClock = () => {'));
    expect(clock.slice(0, clock.indexOf('now: () => now'))).toContain(
      'realTime: false,'
    );
  });
});

describe('manualClock(frameMs)', () => {
  /** The times painted moving a clock of `frameMs` to each of `steps`. */
  const painted = async (frameMs: number, ...steps: number[]) => {
    const clock = manualClock(frameMs);
    const times: number[] = [];
    for (const to of steps) await clock.advance(to, (t) => void times.push(t));
    return { times, now: clock.now() };
  };

  it('paints on a grid of frameMs, and none at a time off it', async () => {
    expect(await painted(10, 25, 40)).toEqual({
      times: [10, 20, 30, 40],
      now: 40,
    });
    expect(await painted(10, 25)).toEqual({ times: [10, 20], now: 25 });
  });

  it('puts the frames of a fractional interval on the grid, rounded to the nanosecond: 60 fps has its third frame at 50', async () => {
    expect(await painted(1000 / 60, 50)).toEqual({
      times: [16.666667, 33.333333, 50],
      now: 50,
    });
    // Moved in steps that end on and off the grid: the same frames.
    expect((await painted(1000 / 60, 16.666667, 20, 33.4, 50)).times).toEqual([
      16.666667, 33.333333, 50,
    ]);
    // Many frames on: frame 300 is at 5 s exactly.
    const { times } = await painted(1000 / 60, 5000);
    expect(times.length).toBe(300);
    expect(times.at(-1)).toBe(5000);
  });

  it('keeps 20 ms as the default', async () => {
    const clock = manualClock();
    const times: number[] = [];
    await clock.advance(50, (t) => void times.push(t));
    expect(times).toEqual([20, 40]);
  });

  it('refuses an interval that is not a positive number of ms', () => {
    for (const frameMs of [0, -20, Number.NaN, Infinity]) {
      expect(() => manualClock(frameMs)).toThrow(
        `manualClock: frameMs ${frameMs} is not a positive number of ms`
      );
    }
  });
});
