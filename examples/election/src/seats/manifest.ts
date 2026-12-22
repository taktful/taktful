import { defineGraphic, gdd, type DataOf } from 'taktful/schema';
import { partyFields } from '../shared/fields.ts';
import { DEFAULT_SEATS, MAX_PARTIES, parties } from '../shared/parties.ts';
import { COALITION_MS } from './coalition.ts';

const graphic = defineGraphic({
  id: 'seats',
  name: 'Seats',
  description:
    'The chamber as a half circle of seats, a dot per seat in its party colour, filled from left to right. Seats not declared yet are grey. A new count recolours the seats that changed in a sweep and counts each party on.',
  version: '1',
  stepCount: 1,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    title: gdd.singleLine({
      label: 'Title',
      default: 'Projected seats',
      maxLength: 30,
      order: 1,
    }),
    total: gdd.integer({
      label: 'Seats in the chamber',
      default: DEFAULT_SEATS,
      minimum: 11,
      maximum: 400,
      order: 2,
    }),
    parties: gdd.list(
      gdd.object({
        ...partyFields,
        seats: gdd.integer({
          label: 'Seats',
          minimum: 0,
          maximum: 400,
          order: 4,
        }),
      }),
      {
        label: 'Parties',
        description:
          'From left to right in the chamber. The seats may add up to fewer than the chamber has: the rest are not declared yet.',
        minItems: 1,
        maxItems: MAX_PARTIES,
        default: parties.map(({ short, name, color, seats }) => ({
          short,
          name,
          color,
          seats,
        })),
        order: 3,
      }
    ),
  }),
  customActions: [
    {
      id: 'coalition',
      name: 'Show a coalition',
      description:
        'Light up the seats of some parties for a few seconds, and count them against the majority. Returns { seats, majority, short }: their seats, whether that is a majority, and how many they are short of one.',
      schema: gdd.object({
        parties: gdd.singleLine({
          label: 'Parties',
          description: 'Short names, separated by commas.',
          default: 'SF,GW,RL',
          minLength: 1,
        }),
      }),
    },
  ],
  actionDurations: [
    { type: 'playAction', duration: 1650 },
    { type: 'stopAction', duration: 600 },
    // From a fade of a title to a sweep through many changes.
    { type: 'updateAction', duration: -1 },
    {
      type: 'customAction',
      customActionId: 'coalition',
      duration: COALITION_MS,
    },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
