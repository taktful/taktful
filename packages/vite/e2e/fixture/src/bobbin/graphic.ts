import { spool } from '../spool/clip.ts';
import descriptor from './manifest.ts';

export default spool(descriptor, import.meta.url, { rest: true });
