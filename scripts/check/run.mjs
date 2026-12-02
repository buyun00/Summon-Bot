import { Repository } from './repository.mjs';
import { checkSource } from './source.mjs';
import { checkDocs, externalTargets, loadDocuments } from './docs.mjs';
import { checkExternal } from './external.mjs';

const mode = process.argv[2] ?? 'all';
if (!['all', 'docs', 'external'].includes(mode)) throw new Error('Expected all, docs or external');
const repo = new Repository();
if (mode === 'all') await checkSource(repo);

const release = repo.json('release.json');
if (release !== undefined && (typeof release?.version !== 'string' || !Number.isInteger(release?.buildNumber))) {
  repo.error('release.json', 1, 'version/buildNumber', 'expected a product version string and integer build number');
}
const documents = loadDocuments(repo);
if (mode === 'external') await checkExternal(repo, externalTargets(repo, documents, release));
else checkDocs(repo, documents, release);

for (const error of [...repo.errors].sort()) console.error(error);
console.log(`Check finished with ${repo.errors.size} error(s).`);
if (repo.errors.size) process.exitCode = 1;
