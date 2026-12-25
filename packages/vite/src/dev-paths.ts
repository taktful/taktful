/** Where `vite dev` serves the problems of every graphic, as JSON. */
export const PROBLEMS_PATH = '/__taktful/problems';
/** The HMR event that carries one graphic's name and problems after a check. */
export const PROBLEMS_EVENT = 'taktful:problems';

/** The payload of PROBLEMS_EVENT. */
export interface ProblemsEvent {
  id: string;
  name: string;
  problems: string[];
}

/**
 * Where `vite dev` serves the folders whose graphic it can't list, as JSON,
 * a NotListed[].
 */
export const NOT_LISTED_PATH = '/__taktful/not-listed';
/** The HMR event that carries them all, a NotListed[], when they change. */
export const NOT_LISTED_EVENT = 'taktful:not-listed';

/** A folder whose graphic the dev server can't list. */
export interface NotListed {
  /** As the project names it: src/news/score. */
  folder: string;
  /**
   * `import`: its manifest did not import, or a file of the graphic is
   * missing. `collision`: another graphic has its id or its output file.
   */
  kind: 'import' | 'collision';
  why: string;
}

/**
 * Where `vite dev` serves placeholder pictures for the harness's data form,
 * as `<PLACEHOLDER_PATH><width>x<height>.svg`.
 */
export const PLACEHOLDER_PATH = '/__taktful/placeholder/';
/** The largest width or height of a placeholder, in pixels. */
export const PLACEHOLDER_MAX = 8192;
/** The sizes the harness offers; the route serves any up to the maximum. */
export const PLACEHOLDER_SIZES = [
  { width: 1920, height: 1080, label: '16:9' },
  { width: 1080, height: 1080, label: '1:1' },
  { width: 1080, height: 1350, label: '4:5' },
  { width: 1080, height: 1920, label: '9:16, tall' },
  { width: 800, height: 450, label: '16:9, small' },
] as const;
/** The path of a placeholder of the given size. */
export const placeholderPath = (width: number, height: number) =>
  `${PLACEHOLDER_PATH}${width}x${height}.svg`;
