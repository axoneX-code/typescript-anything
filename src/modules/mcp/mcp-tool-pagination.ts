import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-tool-pagination — cursor-based pagination for large MCP tool lists:
 * opaque base64url cursors encode the offset, items are sorted by name before
 * slicing (stable order), the page size is clamped to [1..100], and every
 * page carries _meta.totalCount. `ta page` drives it over the live registry
 * feature catalog and answers invalid cursors with a -32602 error frame.
 */

interface ToolDescriptor { name: string; description: string }

interface Page {
  tools: ToolDescriptor[];
  nextCursor?: string;
  _meta: { totalCount: number; offset: number; size: number };
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const o = (parsed as Record<string, unknown>)['o'];
      if (typeof o === 'number' && Number.isInteger(o) && o >= 0) return o;
    }
  } catch { /* fall through to the invalid-cursor path */ }
  return null;
}

function clampSize(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : 10;
  if (!Number.isFinite(n)) return 10;
  return Math.max(1, Math.min(100, Math.floor(n)));
}

/** Cursor pagination over a tool catalog: stable name order, nextCursor, and _meta.totalCount. */
function paginate(tools: readonly ToolDescriptor[], opts: { cursor?: string; size?: unknown }): Page {
  const size = clampSize(opts.size);
  const offset = opts.cursor !== undefined ? (decodeCursor(opts.cursor) ?? 0) : 0;
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  const page = sorted.slice(offset, offset + size);
  const out: Page = { tools: page, _meta: { totalCount: sorted.length, offset, size } };
  if (offset + size < sorted.length) out.nextCursor = encodeCursor(offset + size);
  return out;
}

const pageCommand: CommandSpec = {
  name: 'page',
  summary: 'Cursor-paginate the tool catalog (registry features as tool descriptors) with stable ordering and total counts.',
  usage: 'ta page [--cursor <base64url>] [--size 10] [--json]',
  description: 'Slices the catalog like a tools/list response with pagination params: names are sorted for stable order, the page size is clamped to [1..100] (default 10), nextCursor is an opaque base64url cursor for the next page, _meta.totalCount reports the full catalog size, and an undecodable cursor answers a JSON-RPC -32602 error frame.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const catalog: ToolDescriptor[] = ctx.app.registry.features.map((f) => ({ name: f.feature.id, description: f.feature.description }));
    const cursor = typeof args.flags.cursor === 'string' ? args.flags.cursor : undefined;
    if (cursor !== undefined && decodeCursor(cursor) === null) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32602, message: `invalid cursor: ${cursor.slice(0, 40)}` } }, null, 2) + '\n');
      ctx.log.error(`page: cursor is not a valid base64url offset cursor — got ${cursor.slice(0, 40)}`);
      return 1;
    }
    const page = paginate(catalog, { cursor, size: args.flags.size });
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({ tools: page.tools, nextCursor: page.nextCursor, _meta: page._meta }, null, 2) + '\n');
      return 0;
    }
    ctx.log.table(page.tools.map((t) => ({ name: t.name, description: t.description.slice(0, 72) })));
    ctx.log.info(
      `page: ${page.tools.length} of ${page._meta.totalCount} tools (offset ${page._meta.offset}, size ${page._meta.size}, stable name order)` +
      (page.nextCursor !== undefined ? ` — next page: --cursor ${page.nextCursor}` : ' — last page, no nextCursor'),
    );
    return 0;
  },
};

const m: Module = {
  id: 'mcp-tool-pagination',
  name: 'Tool Pagination',
  category: 'mcp',
  description: 'Cursor-based pagination for large MCP tool lists (ta page): opaque base64url cursors, stable name ordering, clamped page sizes, _meta.totalCount on every page, and -32602 error frames for invalid cursors.',
  keywords: ['mcp', 'pagination', 'cursor', 'tools', 'list'],
  features: [
    { id: 'mcp-tool-pagination:cursor-codec', name: 'Cursor codec', description: 'Cursors are opaque base64url strings encoding {"o":<offset>}; decode validates the JSON shape and non-negative integer offset, and undecodable cursors answer a JSON-RPC -32602 error frame.', kind: 'utility' },
    { id: 'mcp-tool-pagination:page-size', name: 'Page size', description: 'The requested size is clamped into [1..100] with a default of 10, so a hostile or absent size can never request an unbounded page.', kind: 'utility' },
    { id: 'mcp-tool-pagination:stable-order', name: 'Stable order', description: 'Items are sorted by name (localeCompare) before slicing, so identical catalog inputs produce identical pages and cursors never skip or repeat entries.', kind: 'utility' },
    { id: 'mcp-tool-pagination:total-count', name: 'Total count', description: 'Every page carries _meta {totalCount, offset, size} and a nextCursor only when more entries remain — the last page has no nextCursor.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(pageCommand);
  },
};

export default m;
