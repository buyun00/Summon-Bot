export function normalizeLf(text) {
  return String(text).replace(/\r\n/g, '\n');
}

export function replaceExactOnce(content, fileLabel, stepLabel, target, replacement) {
  const normTarget = normalizeLf(target);
  const normReplacement = normalizeLf(replacement);
  const firstIdx = content.indexOf(normTarget);
  if (firstIdx === -1) {
    throw new Error(`[lite-frontend-build] Transform failed in ${fileLabel} (${stepLabel}): target anchor not found.`);
  }
  const secondIdx = content.indexOf(normTarget, firstIdx + normTarget.length);
  if (secondIdx !== -1) {
    throw new Error(`[lite-frontend-build] Transform failed in ${fileLabel} (${stepLabel}): target anchor matched multiple times.`);
  }
  return content.slice(0, firstIdx) + normReplacement + content.slice(firstIdx + normTarget.length);
}
