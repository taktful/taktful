// The sports scoreboard, examples/sports/src/scoreboard, as it is there: two
// steps (the score, then the period under it), updates in place, and a
// custom action that returns a result.
export { default } from '../../examples/sports/src/scoreboard/graphic.ts';

export const updates = [{ homeScore: 1 }, { awayScore: 1, period: '2h' }];

export const actions: Record<string, [string, unknown]> = {
  'celebrate home': ['celebrate', { team: 'home' }],
};
