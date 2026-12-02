import { forEachLimit } from './repository.mjs';

async function request(url, method) {
  const response = await fetch(url, {
    method, signal: AbortSignal.timeout(10_000),
    headers: { 'user-agent': 'Summon-Bot-docs-link-check' },
  });
  await response.body?.cancel();
  return response;
}

async function inspect(url) {
  try {
    let result = await request(url, 'HEAD');
    // Some sites implement HEAD differently. Confirm a deletion with a normal GET.
    if ([400, 403, 404, 405, 410, 501].includes(result.status)) result = await request(url, 'GET');
    const status = result.status;
    const final = new URL(result.url);
    if (status === 429 || ([403, 503].includes(status) &&
        (result.headers.has('retry-after') || result.headers.get('x-ratelimit-remaining') === '0'))) {
      return ['limited', 'rate limited (HTTP ' + status + ')'];
    }
    if ([408, 504].includes(status)) return ['timeout', 'HTTP timeout ' + status];
    if ([401, 403, 407].includes(status) || (result.redirected && /(?:^|\/)(?:login|log-in|signin|sign-in|oauth2?|authorize)(?:[/.]|$)/i.test(final.pathname))) {
      return ['access', 'sign-in or access restriction (HTTP ' + status + ')'];
    }
    if ([404, 410].includes(status)) return ['broken', 'HTTP ' + status + ' on GET'];
    if (!result.ok) return ['uncertain', 'HTTP ' + status];
    return ['ok'];
  } catch (error) {
    const code = error.cause?.code ?? error.name;
    return /timeout|timedout/i.test(code) ? ['timeout', 'request timed out'] : ['uncertain', 'network error: ' + code];
  }
}

export async function checkExternal(repo, urls) {
  const counts = { ok: 0, broken: 0, access: 0, limited: 0, timeout: 0, uncertain: 0 };
  console.log(`External: checking ${urls.size} distinct HTTP(S) destinations.`);
  await forEachLimit([...urls], 4, async ([url, references]) => {
    const [state, reason] = await inspect(url);
    counts[state]++;
    if (state === 'broken') {
      for (const { file, line, target } of references) repo.error(file, line, target, reason);
    } else if (state !== 'ok') {
      const { file, line, target } = references[0];
      console.warn(`${file}:${line}: ${target} — ${reason} (${references.length} references)`);
    }
  });
  console.log('External: ' + Object.entries(counts).map(([key, n]) => `${key}=${n}`).join(', '));
}
