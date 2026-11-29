import { loadWithin, type LoadBudget } from 'taktful';

// For prepare(), given its signal and graphic.loadBudget: the scores the
// data names. When they don't come in time, render() leaves them out.
export async function scores(
  url: string,
  signal: AbortSignal,
  budget: LoadBudget
): Promise<number[] | undefined> {
  const result = await loadWithin(
    fetch(url, { signal }).then(
      (response) => response.json() as Promise<number[]>
    ),
    { what: `Scores ${url}`, signal, budget }
  );
  return result.ok ? result.value : undefined;
}
