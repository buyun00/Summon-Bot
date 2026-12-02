import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { matchesGlob, posix, resolve } from 'node:path';
import { git, root } from './repository.mjs';

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));

function changedPaths() {
  if (event.pull_request) {
    const { base, head } = event.pull_request;
    return git('diff', '--no-renames', '--name-only', '-z', base.sha + '...' + head.sha, '--');
  }
  const head = event.after;
  if (event.before && !/^0+$/.test(event.before)) {
    // A force-push can leave the previous tip outside the branches checkout fetched.
    try { git('cat-file', '-e', event.before + '^{commit}'); }
    catch { git('fetch', '--no-tags', 'origin', event.before); }
    return git('diff', '--no-renames', '--name-only', '-z', event.before, head, '--');
  }
  const defaultBranch = event.repository.default_branch;
  if (event.ref !== 'refs/heads/' + defaultBranch) {
    let base;
    try { base = git('merge-base', 'refs/remotes/origin/' + defaultBranch, head).trim(); }
    catch { /* An orphan branch has no shared files. */ }
    if (base) return git('diff', '--no-renames', '--name-only', '-z', base, head, '--');
  }
  return git('ls-tree', '-r', '--name-only', '-z', head);
}

const { workspaces = [] } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const owners = new Set();
for (const file of changedPaths().split('\0')) {
  if (!['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(posix.basename(file))) continue;
  const dir = posix.dirname(file);
  if (workspaces.some(pattern => matchesGlob(dir, pattern))) owners.add('.');
  else if (existsSync(resolve(root, dir, 'package.json'))) owners.add(dir);
}
const dirs = JSON.stringify([...owners].sort());
console.log('npm ci directories: ' + dirs);
appendFileSync(process.env.GITHUB_OUTPUT, 'directories=' + dirs + '\n');
