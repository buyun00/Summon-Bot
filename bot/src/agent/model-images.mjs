// Externalized Media Shelf model (D1):
// Main conversations and auxiliary loops stay 100% pure-text and pure-append (ZERO inline pixel injection,
// ZERO 8->4 watermark folding, ZERO mid-run prefix rewriting that breaks prompt KV-Cache).
// All visual inspection runs through the unified same-model ephemeral side-channel (`summon_inspect_visual`).
export { getVisualShelfSummary, shelfAssetKey, visualShelfRecords } from '../../../capabilities/platform/visual-shelf.mjs';
