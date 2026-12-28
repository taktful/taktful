# @taktful/tempo

An animation library for any web page. A timeline can be drawn at any time, in any order: every value at time `t` depends only on `t`, so the same animation plays live, scrubs, and exports frame by frame.

tempo runs on its own: it has no dependencies, and needs neither OGraf nor the other `@taktful` packages. To animate OGraf graphics with it, use [`taktful`](https://www.npmjs.com/package/taktful), which includes it.

## Install

```sh
npm install @taktful/tempo
```

## Example

Durations are in milliseconds.

```ts
// take.ts
import { timeline } from '@taktful/tempo';

export const take = (plate: Element) =>
  timeline({ defaults: { duration: 500, ease: 'outCubic' } })
    .from(plate, { x: -300, opacity: 0 })
    .to(plate, { backgroundColor: '#3ed6b5' }, '+=300');
```

Played live:

```ts
// live.ts
import { createPlayer } from '@taktful/tempo';
import { take } from './take.ts';

const player = createPlayer();
await player.play(take(document.querySelector('.plate')!)).finished;
```

Or drawn at the times you ask for:

```ts
// frames.ts
import { createProgram } from '@taktful/tempo';
import { take } from './take.ts';

const program = createProgram();
program.place(take(document.querySelector('.plate')!), { at: 0 });
program.write(250); // the page as it is 250 ms in
```

Optional parts have entries of their own: `/ease`, `/path`, `/split`, `/text`, `/motion`, `/shader` and `/media`.

## Video and audio: what is measured

`createMedia()` from `@taktful/tempo/media` keeps a video or audio element at the time a timeline gives it. Its waits were measured in headless Chromium 158 and Chrome 115, with software compositing at about 60 Hz. No playout host has been measured, nor high-refresh displays or GPU video decode. Until they are, the supported hosts are those at 50–60 Hz, and any other needs a measurement of its own first. [Measured hosts](https://taktful.github.io/taktful/#/media/measured) has the details.

A taktful export plays no media and [refuses a graphic with a media target](https://taktful.github.io/taktful/#/loading/video-export).

## Docs

- [Introduction](https://taktful.github.io/taktful/#/introduction)
- [Tweens and targets](https://taktful.github.io/taktful/#/tweens)
- [Player](https://taktful.github.io/taktful/#/player)
- [Program and export](https://taktful.github.io/taktful/#/program)
- [Video and audio targets](https://taktful.github.io/taktful/#/media)
- [API index](https://taktful.github.io/taktful/#/api)
