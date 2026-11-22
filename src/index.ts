/**
 * typescript-anything — proof-based JavaScript to TypeScript rewriter.
 *
 * Public API surface. The CLI lives in `dist/cli.js` (bin: `ta`); the
 * recording harness API lives in `dist/api.js`.
 */

export { buildApp } from './registry.js';
export { loadConfig, DEFAULT_CONFIG } from './config.js';
export { createLogger } from './logger.js';
export { createEventBus } from './bus.js';
export { createSerializer } from './codecs-core.js';
export { canonicalString, merkleRoot } from './canonical.js';
export { deepCompare } from './compare.js';
export { createRng } from './rng.js';
export { inferType } from './infer.js';
export { countMarkers, stripMarkerBlocks, markBegin, markEnd } from './markers.js';
export { callUnit } from './runner.js';
export { CORE_COMMANDS } from './commands/index.js';
export { VERSION } from './commands/basic.js';
export * from './types.js';
