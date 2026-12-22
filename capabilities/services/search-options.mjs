export function formatUnavailableOptions(surface, { internalEngineCall = false } = {}) {
  const out = {};
  if (!internalEngineCall && surface.dispatchable_work_engines.length) {
    out.available_work_engines = surface.dispatchable_work_engines;
  }
  if (surface.other_search_connections.length) {
    out.other_search_connections = surface.other_search_connections;
  }
  out.basic_fallback_eligible = !internalEngineCall && surface.basic_fallback.eligible;
  if (surface.basic_fallback.reason) out.basic_fallback_reason = surface.basic_fallback.reason;
  return out;
}
