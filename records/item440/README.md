# Item 440: the probes and the two attempts

A callback of a returned timeline that repeats calls an action and then gives
the timeline fewer repeats or another `yoyo`. Between two frames the timeline
stays where it ended. In the callback it can be drawn at its new end, and a
later `.to()` can play the end of the last round again.

Two attempts at a fix stopped. Main keeps the fault as a documented limit:
`docs/pages/gsap.html` has it, and
`packages/gsap-adapter/test/finish-then-cut.test.ts` pins it. This directory has
the sources of the probes and of the prototypes that are left. It isn't part of
the build or the tests, and isn't for merging.

## Running a probe

In an installed checkout that has the commits `da6587c` (main) and `e6fd9ed`
(the first attempt), with Node 24 and GSAP 3.15.1:

```sh
cd records/item440
./setup.sh
node --no-warnings attempt-2/opus-repro.ts
```

`setup.sh` builds the versions of `gsap.ts` that the probes compare, in `src/`:

| Version | What it is                                       |
| ------- | ------------------------------------------------ |
| `main`  | `da6587c`; `4e5c6ab`, #197's base, is the same   |
| `head`  | `e6fd9ed`, the first attempt                     |
| `x`     | main and `attempt-2/fable-prototype.patch`       |
| `cand`  | main and the changes of `opus-prototype.py`      |
| `…b`    | a second copy of each, for a page that loads two |

Always run from `records/item440`. A probe plays each case twice: with the calls
in the callback, and between two frames ("outside"). It moves GSAP's clock by
hand, so the answers are the same each time. Outputs go to `out/`, which git
ignores, as it does `src/` and `node_modules`.

## First attempt: #197

The adapter noted where a `finish()` in a draw had left the timeline, and worked
out from the calls that came after it whether the timeline should stay there.

In nine probes (275,826 takes that end; `opus-p1.ts` to `opus-p3.ts` and
`sol-grid.mjs` are four of the nine) it put right 5,364 pictures in the frame of
the callback and 4,599 at the end, and broke none. Other probes found these:

- A second `onComplete`, when the take is in a timeline that has a
  `timelineHandle()` too, when the callback adds it to a new timeline before the
  action, or when it calls `gsap.exportRoot()` before the cut while another take
  is on the root (A5 in `opus-repro.ts`).
- The picture, when a child was changed with `restart()` or `resetTo()`, when
  the timeline around it was given its own time again
  (`host.time(host.time())`) or `timeScale(2)` in a slow frame, or after
  `tweenTo()` and a cut.
- Whether the take is on GSAP's root after a later call: in one random take it
  is off it, as outside, where main leaves it on. The rule for landing allowed
  no change there.
- In 100,000 random takes: 75 pictures in the frame, 71 at the end and 333
  `onComplete` counts that main had right. 53 of the 75 and 48 of the 71 came
  from a forced call of GSAP's internal `render()`, which isn't public API.

| Probe in `attempt-1/`        | What it plays                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `opus-repro.ts`              | The cases above, one by one: main, outside and the attempt                                                                    |
| `opus-reattach.ts`           | 528 takes that are moved to another timeline or the root, with one and two copies of the adapter                              |
| `opus-p1.ts` to `opus-p3.ts` | Lists of changes × kinds of timeline × frame lengths: 51,840, 43,776 and 73,440 takes                                         |
| `opus-p7.ts`, `opus-p9.ts`   | More changes and later calls; plain changes with early and late later calls                                                   |
| `opus-p8.ts`                 | Random changes (`N` takes from `SEED`)                                                                                        |
| `opus-p10.ts`, `opus-p11.ts` | More lists: a pause or a changed child, and a cut                                                                             |
| `opus-p12.ts`                | Timelines that are put on the root again                                                                                      |
| `opus-mix.ts`                | Random changes, with about 90 more kinds than `p8`; `SPEC` is a file of takes to play instead                                 |
| `sol-grid.mjs`               | 13,824 takes; the version is its argument                                                                                     |
| `sol-mix.py`, `sol-mix.ts`   | Random changes in main and the attempt, compared (one of 8,000 takes is off the root; `python3 -I attempt-1/sol-mix.py 8000`) |
| `sol-root-case.ts`           | That one take (`V`)                                                                                                           |
| `sol-accessor.mjs`           | A target whose setter calls the action (`V`)                                                                                  |
| `sol-returned-tween.mts`     | `take()` returns a tween, not a timeline (`V`, `OUT`)                                                                         |

`opus-p*.ts` and `opus-mix.ts` play one version and write its answers. Play two,
and compare them:

```sh
for v in main head; do
  V=$v N=3000 SEED=11 OUT=out/mix-$v-11.json \
    node --no-warnings attempt-1/opus-mix.ts
done
python3 -I compare.py out/mix-main-11.json out/mix-head-11.json 2
python3 -I reduce.py head 11
```

`compare.py` counts what was fixed and broken, and prints that many examples of
each. `reduce.py` takes the broken takes of the mix and leaves out changes until
only those that matter are left. `V` is the version, `AF` the later call of
`p1` to `p3` and `p12` (`pp` for `pause().play()`, `to` for a `.to()`), and
`ENDCALL=1` adds a `.call()` at the end of the timeline. `p1` to `p3` take one
to three minutes each.

In some takes a stall skips the callback in the first play, or the probe's own
second handle makes the later call. Differences in those come from the probe.

## Second attempt

The draw that `finish()` is called in ends early, so that the cut comes outside
it. Opus's and Fable's prototypes end it in `finish()`, and Astra's ended it at
the first call that shortened the timeline. None of the three landed:

- **Astra's** completed the draw just before that call. It broke when the
  timeline was removed and added again before `repeat(0)`, and
  `repeat(0), kill()` then gave an `onComplete` that main doesn't. The prototype
  wasn't kept. `astra-order.mts` is the probe that it left.
- **Opus's** (`opus-prototype.py`) ends the draw in `finish()` and leaves the
  frames under it with a thrown value. Nothing that main had right broke in the
  528 takes of `opus-reattach.ts`, and 14 rows of two mixes of 6,000 (seeds 11
  and 5) were still broken. But 25 of the 509 passing tests in
  `finish-in-draw.test.ts` fail: `kill()`, `restart()`, `reverse()` and a
  throwing `onComplete` after the action, and a `.to()` followed by a reset.
- **Fable's** (`fable-prototype.patch`) does the same in 99 added lines. Each
  case that broke the first attempt is as outside. In a mix of 3,000 takes
  (seeds 11 and 12), 1.4 to 1.9 % went from right to wrong, and in the 48 takes
  with a `kill()` the `onComplete` count and the action's answer change.

| Probe in `attempt-2/`                   | What it plays                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| `opus-repro.ts`, `fable-repro.ts`       | The cases that broke the first attempt (Fable's has some more)                         |
| `opus-reattach.ts`, `fable-reattach.ts` | The 528 takes; `VS='x;x+xb'` gives Fable's with one and two copies                     |
| `opus-calls.ts`, `fable-calls.ts`       | The order of `onComplete`, the action's answer and the calls; `V=main,x` for Fable's   |
| `opus-length.ts`                        | A `.to()` and then a reset                                                             |
| `opus-waiter.ts`                        | Whether and when the action answers                                                    |
| `opus-siblings.ts`                      | How often the callbacks of other children run                                          |
| `fable-trace.ts`, `fable-leave.ts`      | The timeline's state before and after `finish()` in a draw, and after leaving the draw |
| `sol-order.mjs`, `astra-order.mts`      | Cases that only a later call tells apart                                               |

The last two are why no third attempt followed. After `repeat(0)` in the
callback, the adapter can't know whether a `kill()` comes next, or code that
reads what `onComplete` did. The two need different answers.

A later attempt needs a decision on each answer of `finish-in-draw.test.ts` that
it changes, and a check of how often the callbacks of other children run.

## The way round

Make the cut once the action has answered, in its `then()`. The timeline then
ends where it does outside a callback: 0 of 2,880 takes differ in `opus-grid.ts`,
and 0 of 2,208 in `fable-then-cut.test.ts`. It doesn't hold:

- when something is added to the timeline before the action has answered: 30 of
  360 takes, and it can play over what a stop has reset
- when the timeline has `repeatRefresh`, `onRepeat` calls the action and a
  `.to()` is added later: 24 of 360 takes in both `opus-shapes.ts` and
  `opus-early.ts`. In the rows that were read, the cut in the callback gives the
  same wrong answer. The cause wasn't traced
- for some timelines in a playing timeline of the page: 56 of 720 takes without `smoothChildTiming`, and 22 of 720 with it, which call `onComplete` once more

| Probe in `way-round/`                     | What it plays                                                                                                    |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `opus-grid.ts`                            | 6 cuts, 4 callbacks, 3 actions, with and without `skipAnimation`                                                 |
| `opus-shapes.ts`, `opus-early.ts`         | Other timelines, a timeline of the page; a `.to()` before the action has answered                                |
| `astra-order.mts`, `astra-expression.mts` | The same with a stop that resets; the cut as the arrow's value, which gives GSAP's thenable and can stay pending |
| `sol-after-answer.mjs`                    | The same with `finish()` on a handle, without an action                                                          |
| `fable-then-cut.test.ts`, `fable-sum.py`  | A vitest file with its own grid, and its tables                                                                  |

`opus-shapes.ts` also prints 120 `slowUpdate` takes as differing, with
`no answer`. It stops waiting before the slow action has answered.
`opus-early.ts` waits longer, and 0 of its 720 differ.

`fable-then-cut.test.ts` needs a checkout of `da6587c`: copy it to
`packages/gsap-adapter/test/` there, and run it with `OUT` set to a file for
`fable-sum.py` to read.
