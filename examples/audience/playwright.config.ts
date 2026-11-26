import { playwrightConfig } from 'taktful/testing';
import { defineConfig } from '@playwright/test';

// Tests run against `vite preview` of the built folder on this port.
export default defineConfig(playwrightConfig({ port: 4441 }));
