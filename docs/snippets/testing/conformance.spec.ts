import { ografConformance } from 'taktful/conformance';
import { expect, test } from '@playwright/test';

// The news lower third's update takes different times for different data,
// declared -1 in its manifest: each given update is measured on air.
ografConformance(test, expect, 'lower-third', {
  updateData: { name: 'Sam Carter' },
  updateDurations: [
    { data: { name: 'Sam Carter' }, duration: 500 },
    { data: { position: 'center' }, duration: 1350 },
  ],
});

// The spec and what DevTool needs only, for a graphic not built with
// taktful.
ografConformance(test, expect, 'logo', { profiles: ['spec', 'devtool'] });
