import type { Module, PortTransform } from '../../types.js';
import { markBegin, markEnd } from '../../markers.js';
import { sha256Hex } from '../../util.js';

/**
 * port-marker-writer — wraps the WHOLE incoming source in a single
 * provenance marker block (id 'port-marker-writer:wrapped'). The content
 * between the begin/end markers is the source byte-exact, witnessed by a
 * sha256 digest and byte count of the contained text. The wrapper is
 * id-stable and idempotent; its newline framing follows the source (CRLF
 * sources get CRLF markers).
 *
 * Reversal semantics: stripping this marker id removes the whole wrapped
 * port in one shot (kill-switch) — original .js sources are never modified
 * by `ta port`, which only writes derived .ts outputs.
 */
const WRAP_ID = 'port-marker-writer:wrapped';

const transform: PortTransform = {
  id: WRAP_ID,
  name: 'Whole-file provenance wrapper',
  description:
    'Wraps the entire incoming source in one provenance marker block with a sha256 containment proof; CRLF sources keep CRLF framing; re-wraps are skipped idempotently.',
  transform(source, _evidence, ctx) {
    if (source.includes(markBegin(WRAP_ID))) {
      ctx.log.debug(`port-marker-writer: '${WRAP_ID}' already present — skipped (id-stable idempotency)`);
      return source;
    }
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    const bytes = Buffer.byteLength(source, 'utf8');
    const digest = sha256Hex(source);
    const endsWithNewline = source === '' || source.endsWith('\n');
    const framed = endsWithNewline ? source : source + nl;
    const head =
      `${markBegin(WRAP_ID)}${nl}` +
      `// provenance: whole-file containment — ${bytes} byte(s), sha256=${digest}${nl}` +
      `// the content below is byte-exact (CRLF preserved${endsWithNewline ? '' : '; one framing newline was appended before the end marker'})${nl}` +
      `// stripping this single marker id discards the wrapped port wholesale (kill-switch); original .js sources stay untouched${nl}`;
    return `${head}${framed}${markEnd(WRAP_ID)}${nl}`;
  },
};

const m: Module = {
  id: 'port-marker-writer',
  name: 'Marker Writer',
  category: 'port',
  description:
    'Wraps the whole source in a single provenance marker block proving byte-exact containment via sha256, with CRLF-safe framing and a stable marker id.',
  keywords: ['marker', 'provenance', 'wrap', 'sha256', 'port'],
  features: [
    { id: 'port-marker-writer:whole-wrap', name: 'Whole wrap', description: 'The entire incoming source is placed inside one begin/end marker pair; nothing is edited or reformatted inside.', kind: 'transform' },
    { id: 'port-marker-writer:containment-proof', name: 'Containment proof', description: 'A provenance line records the byte count and sha256 of the contained source so byte-exactness is independently verifiable after the port.', kind: 'utility' },
    { id: 'port-marker-writer:crlf-safe', name: 'CRLF safe', description: 'Marker framing newlines match the source (CRLF sources get CRLF marker lines); stripping stays CRLF-safe through the shared marker protocol.', kind: 'transform' },
    { id: 'port-marker-writer:id-stable', name: 'Id stable', description: 'The wrapper always uses the constant id port-marker-writer:wrapped and is skipped (not nested) when that id is already present.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
