import {
  type DrawInfo,
  drawTarget,
  fromTo,
  tempoElement,
  timeline,
  UnsupportedError,
} from 'taktful';
import { type DataOf, defineGraphic, gdd, Type } from 'taktful/schema';

const descriptor = defineGraphic({
  id: 'clock',
  name: 'UTC clock',
  supportsNonRealTime: true,
  schema: gdd.object({ epoch: Type.Optional(gdd.integer()) }),
});

export default tempoElement(descriptor, {
  url: import.meta.url,
  styles: 'time { opacity: 0; }',
  setup(graphic) {
    const face = document.createElement('time');
    graphic.stage.append(face);

    const clock = (data: DataOf<typeof descriptor>) => ({
      tick: 0,
      [drawTarget](info: DrawInfo) {
        const now =
          info.realTime || data.epoch === undefined
            ? Date.now()
            : data.epoch + info.time;
        const time = new Date(now).toISOString().slice(11, 19);
        if (face.textContent !== time) face.textContent = time;
      },
    });

    return {
      take(_, data) {
        if (graphic.renderType === 'non-realtime' && data.epoch === undefined)
          throw new UnsupportedError('The clock needs an epoch for export');
        return timeline().set(face, { opacity: 1 });
      },
      whileOnAir: (data) =>
        fromTo(
          clock(data),
          { tick: 0 },
          {
            tick: 1,
            duration: 1000,
            ease: 'linear',
            iterations: Infinity,
          }
        ),
      update: () => ({}),
      takeout: () => timeline().to(face, { opacity: 0, duration: 200 }),
    };
  },
});
