/** Where `vite dev` serves the problems of every graphic, as JSON. */
export const PROBLEMS_PATH = '/__taktful/problems';
/** The HMR event that carries one graphic's problems after a check. */
export const PROBLEMS_EVENT = 'taktful:problems';

/** The payload of PROBLEMS_EVENT. */
export interface ProblemsEvent {
  id: string;
  problems: string[];
}
