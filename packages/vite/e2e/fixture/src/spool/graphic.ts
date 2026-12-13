import { spool } from './clip.ts';
import descriptor from './manifest.ts';

export default spool(descriptor, import.meta.url, { rest: false });
