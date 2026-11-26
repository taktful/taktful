import { defineGraphic, gdd, type DataOf } from 'taktful/schema';

const team = (label: string, short: string, color: string, order: number) => ({
  name: gdd.singleLine({
    label: `${label} team`,
    description: 'Three letters, as on the scoreboard.',
    default: short,
    minLength: 1,
    maxLength: 3,
    order,
  }),
  color: gdd.colorRRGGBB({
    label: `${label} colour`,
    default: color,
    order: order + 2,
    hidden: true,
  }),
});

const home = team('Home', 'HOM', '#e5383b', 1);
const away = team('Away', 'AWY', '#3d8bff', 2);

const graphic = defineGraphic({
  id: 'scoreboard',
  name: 'Scoreboard',
  description:
    'A score bug in the top-left corner. Step 0 is the score, step 1 adds the period below it. A new score rolls in place.',
  version: '1',
  // Step 0: the score. Step 1: the score and the period.
  stepCount: 2,
  supportsRealTime: true,
  supportsNonRealTime: true,
  schema: gdd.object({
    homeName: home.name,
    awayName: away.name,
    homeScore: gdd.integer({
      label: 'Home score',
      default: 0,
      minimum: 0,
      maximum: 99,
      order: 5,
    }),
    awayScore: gdd.integer({
      label: 'Away score',
      default: 0,
      minimum: 0,
      maximum: 99,
      order: 6,
    }),
    homeColor: home.color,
    awayColor: away.color,
    period: gdd.select(['1h', 'ht', '2h', 'et', 'pen'], {
      label: 'Period',
      labels: {
        '1h': '1st half',
        ht: 'Half time',
        '2h': '2nd half',
        et: 'Extra time',
        pen: 'Penalties',
      },
      default: '1h',
      order: 9,
    }),
  }),
  customActions: [
    {
      id: 'celebrate',
      name: 'Celebrate a goal',
      description:
        "Flash the scoring team's side. Change the score with an update. Returns { team, celebrations }: how many times this graphic has celebrated that team.",
      schema: gdd.object({
        team: gdd.select(['home', 'away'], {
          label: 'Team',
          labels: { home: 'Home', away: 'Away' },
          default: 'home',
        }),
      }),
    },
  ],
  actionDurations: [
    {
      type: 'playAction',
      duration: 650,
      // Into step 0 from the start. Step 1 takes 350 ms from step 0 and
      // longer straight from the start: -1, unknown.
      steps: [
        { step: 0, duration: 650 },
        { step: 1, duration: -1 },
      ],
    },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 450 },
    { type: 'customAction', customActionId: 'celebrate', duration: 800 },
  ],
});

export default graphic;
export type Data = DataOf<typeof graphic>;
