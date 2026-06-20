// glob.mjs — minimal gitignore-style glob matching for include/exclude/.brainignore.
// Supports **, *, ?, and bare patterns matching the basename anywhere. Dependency-free.

function toRegex(pattern) {
  let p = pattern.trim();
  if (p === '') return null;
  const anchored = p.includes('/');
  // normalize a leading ./ or /
  p = p.replace(/^\.?\//, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') { // **
        // **/ -> any dirs (incl none); ** -> anything
        if (p[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else { re += '[^/]*'; }
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // a trailing-dir pattern like "node_modules/" should match its contents too
  if (p.endsWith('/')) re += '.*';
  const body = anchored ? `^${re}$` : `(?:^|.*/)${re}$`;
  return new RegExp(body);
}

const cache = new Map();
function rx(pattern) {
  if (!cache.has(pattern)) cache.set(pattern, toRegex(pattern));
  return cache.get(pattern);
}

// match a POSIX relative path against one glob
export function matchGlob(relPath, pattern) {
  const r = rx(pattern);
  if (!r) return false;
  const path = relPath.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (r.test(path)) return true;
  // bare patterns (no slash) also match the basename
  if (!pattern.includes('/')) {
    const base = path.split('/').pop();
    if (rx(pattern).test(base)) return true;
  }
  return false;
}

export function matchesAny(relPath, patterns = []) {
  return patterns.some((p) => matchGlob(relPath, p));
}
