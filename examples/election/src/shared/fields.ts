/**
 * The parts of the manifests that describe a party. Only manifests import
 * this: the build replaces a manifest with its JSON, so the schema helpers
 * stay out of the graphics' bundle.
 */
import { gdd } from 'taktful/schema';

/** The fields every graphic asks of a party. */
export const partyFields = {
  short: gdd.singleLine({
    label: 'Short name',
    description: 'Up to four letters, as on the legend.',
    minLength: 1,
    maxLength: 4,
    order: 1,
  }),
  name: gdd.singleLine({ label: 'Name', maxLength: 30, order: 2 }),
  color: gdd.colorRRGGBB({ label: 'Colour', order: 3 }),
};
