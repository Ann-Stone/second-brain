// yaml-lite — a tiny, dependency-free parser for the YAML *subset* this project uses.
// Supports: block maps, block lists, block maps inside list items, scalars
// (quoted / unquoted / bool / int / null), inline `#` comments, flow lists `[a, b]`,
// and flow maps `{a: b}`. It deliberately throws on anything outside this subset so a
// malformed config fails loudly instead of silently mis-parsing.
//
// This is NOT a general YAML implementation — it exists so the brain's scripts can read
// brain.config.yaml / llm.config.yaml with zero runtime dependencies.

function stripComment(line) {
  let inS = false, inD = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d+\.\d+$/.test(s)) return parseFloat(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s.startsWith('[') && s.endsWith(']')) return parseFlowList(s);
  if (s.startsWith('{') && s.endsWith('}')) return parseFlowMap(s);
  return s;
}

// Split on a delimiter at depth 0, respecting quotes and nested []/{}.
function splitTop(body, delim) {
  const out = [];
  let depth = 0, inS = false, inD = false, cur = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    if (!inS && !inD) {
      if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') depth--;
      else if (c === delim && depth === 0) { out.push(cur); cur = ''; continue; }
    }
    cur += c;
  }
  if (cur.trim() !== '' || out.length) out.push(cur);
  return out;
}

function parseFlowList(s) {
  const body = s.slice(1, -1).trim();
  if (body === '') return [];
  return splitTop(body, ',').map((p) => parseScalar(p));
}

function parseFlowMap(s) {
  const body = s.slice(1, -1).trim();
  const obj = {};
  if (body === '') return obj;
  for (const pair of splitTop(body, ',')) {
    const idx = pair.indexOf(':');
    if (idx === -1) throw new Error(`yaml-lite: bad flow-map entry: ${pair}`);
    obj[pair.slice(0, idx).trim()] = parseScalar(pair.slice(idx + 1));
  }
  return obj;
}

function indentOf(line) {
  const m = line.match(/^( *)/);
  return m[1].length;
}

// Parse a block starting at lines[i] whose items sit at column `indent`.
// Returns [value, nextIndex].
function parseBlock(lines, i, indent) {
  // List?
  if (i < lines.length && indentOf(lines[i]) === indent && /^- /.test(lines[i].slice(indent))) {
    const arr = [];
    while (i < lines.length) {
      if (indentOf(lines[i]) < indent) break;
      if (indentOf(lines[i]) > indent) throw new Error(`yaml-lite: bad list indent at: ${lines[i]}`);
      const rest = lines[i].slice(indent);
      if (!/^- /.test(rest)) break;
      const after = rest.slice(2);
      const childIndent = indent + 2;
      if (after.includes(':') && !/^["'\[{]/.test(after.trim())) {
        // list item that begins a block map on the same line: `- key: value`
        lines[i] = ' '.repeat(childIndent) + after;
        const [val, ni] = parseBlock(lines, i, childIndent);
        arr.push(val);
        i = ni;
      } else if (after.trim() === '') {
        // `-` then nested block on following lines
        const [val, ni] = parseBlock(lines, i + 1, childIndent);
        arr.push(val);
        i = ni;
      } else {
        arr.push(parseScalar(after));
        i++;
      }
    }
    return [arr, i];
  }

  // Map
  const obj = {};
  while (i < lines.length) {
    const ind = indentOf(lines[i]);
    if (ind < indent) break;
    if (ind > indent) throw new Error(`yaml-lite: unexpected indent at: ${lines[i]}`);
    const content = lines[i].slice(indent);
    if (/^- /.test(content)) break; // a list at this indent belongs to the parent
    const cidx = content.indexOf(':');
    if (cidx === -1) throw new Error(`yaml-lite: expected 'key:' at: ${lines[i]}`);
    const key = content.slice(0, cidx).trim();
    const valuePart = content.slice(cidx + 1).trim();
    if (valuePart === '') {
      // nested block (map or list) on deeper lines, or empty
      const next = i + 1;
      if (next < lines.length && indentOf(lines[next]) > indent) {
        const childIndent = indentOf(lines[next]);
        const [val, ni] = parseBlock(lines, next, childIndent);
        obj[key] = val;
        i = ni;
      } else {
        // could be a same-indent list (block list under a key, common YAML style)
        if (next < lines.length && indentOf(lines[next]) === indent && /^- /.test(lines[next].slice(indent))) {
          const [val, ni] = parseBlock(lines, next, indent);
          obj[key] = val;
          i = ni;
        } else {
          obj[key] = null;
          i++;
        }
      }
    } else {
      obj[key] = parseScalar(valuePart);
      i++;
    }
  }
  return [obj, i];
}

export function parseYaml(text) {
  const raw = text.split('\n');
  const lines = [];
  for (const r of raw) {
    if (r.includes('\t')) throw new Error('yaml-lite: tabs are not allowed in indentation');
    const stripped = stripComment(r).replace(/\s+$/, '');
    if (stripped.trim() === '') continue;
    lines.push(stripped);
  }
  if (lines.length === 0) return {};
  const baseIndent = indentOf(lines[0]);
  const [val] = parseBlock(lines, 0, baseIndent);
  return val;
}
