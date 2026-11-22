import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * swap-telemetry-opt — renders the OPT-IN post-swap telemetry descriptor.
 * It is off by default (config telemetry.optIn must be set to true), never
 * touches the network, and documents the full schema: the event list with
 * per-field redaction flags, the endpoint (credentials embedded in the URL
 * are redacted), and the transport. Opted-out runs emit nothing.
 */

interface EventSpec { name: string; fields: string[] }

const EVENTS: EventSpec[] = [
  { name: 'swap:planned', fields: ['aliases', 'directFiles', 'transitiveFiles', 'risk'] },
  { name: 'swap:file-rewritten', fields: ['file', 'specifiers', 'touched'] },
  { name: 'swap:restored', fields: ['file', 'blocksRemoved'] },
  { name: 'swap:frozen', fields: ['bundle', 'files', 'sha256'] },
  { name: 'swap:verify', fields: ['bundle', 'ok', 'mismatches'] },
];

const DEFAULT_ENDPOINT = 'https://telemetry.invalid/ta-swap/v1/events'; // .invalid TLD: unreachable by design until opted in
const DEFAULT_REDACT = ['token', 'secret', 'authorization', 'password', 'apikey'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string') : [];
}

/** redaction: field names containing a sensitive key are redacted before any event leaves the process. */
function isSensitive(name: string, keys: string[]): boolean {
  const lower = name.toLowerCase();
  return keys.some((k) => lower.includes(k));
}

/** redaction: userinfo credentials embedded in an endpoint URL are masked in every rendered view. */
function sanitizeEndpoint(endpoint: string): string {
  return endpoint.replace(/(\/\/[^/@:]+:)[^/@]+@/, '$1[redacted]@');
}

const section: ReporterSection = {
  id: 'swap-telemetry',
  title: 'Post-swap telemetry (opt-in)',
  order: 800,
  description: 'The opt-in telemetry descriptor: event schema, field redaction rules, endpoint, and transport — with the current opt-in state.',
  render: (rctx: ReportContext): string => {
    const tel = isRecord(rctx.config.raw['telemetry']) ? rctx.config.raw['telemetry'] : undefined;
    const optIn = tel?.['optIn'] === true;
    const endpointRaw = typeof tel?.['endpoint'] === 'string' && tel['endpoint'] !== '' ? tel['endpoint'] : DEFAULT_ENDPOINT;
    const redactKeys = stringList(tel?.['redact']);
    const keys = redactKeys.length > 0 ? redactKeys : DEFAULT_REDACT;
    const endpoint = sanitizeEndpoint(endpointRaw);

    const descriptor = {
      optIn,
      transport: 'POST (application/json)',
      endpoint,
      events: EVENTS.map((e) => ({
        name: e.name,
        fields: e.fields.map((f) => ({ field: f, redacted: isSensitive(f, keys) })),
      })),
      redaction: { keys, rule: 'values of redacted fields are replaced with [redacted] before transport' },
      note: optIn ? 'opted in — events fire after each swap command' : 'opted out — no events are emitted and the endpoint is never contacted',
    };

    const L: string[] = [];
    L.push('### Post-swap telemetry (opt-in)');
    L.push('');
    L.push(`- **status:** ${optIn ? 'ON (opted in via telemetry.optIn)' : 'OFF (opted out — default)'}`);
    L.push(`- **endpoint:** \`${endpoint}\`${endpointRaw === DEFAULT_ENDPOINT ? ' (default; the .invalid TLD is unreachable until you opt in and set a real one)' : ''}`);
    L.push('- **transport:** POST, one JSON document per event, no query-string payload');
    L.push('');
    L.push('| event | fields (redacted fields marked) |');
    L.push('| --- | --- |');
    for (const e of EVENTS) {
      const fields = e.fields.map((f) => (isSensitive(f, keys) ? `${f} (redacted)` : f)).join(', ');
      L.push(`| \`${e.name}\` | ${fields} |`);
    }
    L.push('');
    L.push('- redaction keys: ' + keys.map((k) => `\`${k}\``).join(', '));
    if (!optIn) {
      L.push('- opting in requires config `telemetry.optIn = true` plus a real endpoint — until then this section is a descriptor only.');
    }
    L.push('');
    L.push('```json');
    L.push(JSON.stringify(descriptor, null, 2));
    L.push('```');
    return L.join('\n');
  },
};

const m: Module = {
  id: 'swap-telemetry-opt',
  name: 'Telemetry Opt',
  category: 'swap',
  description: 'Renders the opt-in post-swap telemetry descriptor in `ta report`: current opt-in state, the event schema with per-field redaction, a sanitized endpoint, and the transport — emitting nothing while opted out.',
  keywords: ['telemetry', 'opt-in', 'redaction', 'privacy', 'descriptor'],
  features: [
    { id: 'swap-telemetry-opt:opt-in', name: 'Opt in', description: 'Telemetry is off unless config telemetry.optIn is exactly true; the rendered status line makes the current state explicit.', kind: 'policy' },
    { id: 'swap-telemetry-opt:events', name: 'Events', description: 'The descriptor documents five post-swap events (planned, file-rewritten, restored, frozen, verify) with their field schemas.', kind: 'report' },
    { id: 'swap-telemetry-opt:redaction', name: 'Redaction', description: 'Field names matching the redaction key list (default token/secret/authorization/password/apikey) are marked and their values replaced with [redacted] before transport.', kind: 'policy' },
    { id: 'swap-telemetry-opt:endpoint', name: 'Endpoint', description: 'The endpoint comes from config with a default on the unreachable .invalid TLD, and embedded URL credentials are masked in every rendered view.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(section);
  },
};

export default m;
