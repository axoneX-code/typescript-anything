import type { EventName, EventHandler, EventBus } from './types.js';

/** Minimal sequential async event bus shared by the engine and all modules. */
export function createEventBus(): EventBus {
  const handlers = new Map<EventName, EventHandler[]>();
  const on = (event: EventName, handler: EventHandler): (() => void) => {
    const list = handlers.get(event) ?? [];
    list.push(handler);
    handlers.set(event, list);
    return () => {
      const cur = handlers.get(event);
      if (!cur) return;
      const idx = cur.indexOf(handler);
      if (idx >= 0) cur.splice(idx, 1);
    };
  };
  return {
    on,
    emit: async (event, payload) => {
      const list = handlers.get(event);
      if (!list) return;
      for (const h of [...list]) {
        try {
          await h(payload);
        } catch (err) {
          // A misbehaving module listener must never break the pipeline.
          process.stderr.write(`[bus] handler error on '${event}': ${String(err)}\n`);
        }
      }
    },
  };
}
