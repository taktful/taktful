/**
 * What is wrong with the types in an OGraf method's result, one message
 * each, empty when nothing is. `undefined` is fine here (where the spec
 * allows it is the caller's to say). A payload is an object: `statusCode`
 * an HTTP status (an integer from 100 to 599), `statusMessage` a string
 * when there, `currentStep` a step (an integer, 0 or more, below
 * `stepCount` when that is positive) or undefined. Which keys may be there
 * at all is checked separately, where the keys can be read in the page.
 */
export function payloadProblems(
  result: unknown,
  { stepCount }: { stepCount?: number } = {}
): string[] {
  if (result === undefined) return [];
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return [`${JSON.stringify(result)} is not an object`];
  }
  const { statusCode, statusMessage, currentStep } = result as Record<
    string,
    unknown
  >;
  const problems: string[] = [];
  if (
    typeof statusCode !== 'number' ||
    !Number.isInteger(statusCode) ||
    statusCode < 100 ||
    statusCode > 599
  ) {
    problems.push(
      `statusCode ${JSON.stringify(statusCode)} is not an HTTP status (an integer from 100 to 599)`
    );
  }
  if (statusMessage !== undefined && typeof statusMessage !== 'string') {
    problems.push(
      `statusMessage ${JSON.stringify(statusMessage)} is not a string`
    );
  }
  if (currentStep !== undefined) {
    if (
      typeof currentStep !== 'number' ||
      !Number.isInteger(currentStep) ||
      currentStep < 0
    ) {
      problems.push(
        `currentStep ${JSON.stringify(currentStep)} is not a step (an integer, 0 or more)`
      );
    } else if (
      stepCount !== undefined &&
      stepCount > 0 &&
      currentStep >= stepCount
    ) {
      problems.push(
        `currentStep ${currentStep} is past the last of ${stepCount} steps`
      );
    }
  }
  return problems;
}
