/** Mermaid text helpers of the generated graphs in `architecture/`. */

/** A node id from `parts`: each character that is not a word character is `_`. */
export function nodeId(...parts) {
  return parts.join('_').replaceAll(/\W/g, '_');
}

/** `value` with the characters that end a Mermaid label written as entities. */
export function text(value) {
  return String(value)
    .replaceAll('"', '#quot;')
    .replaceAll('<', '#lt;')
    .replaceAll('>', '#gt;');
}

/** A quoted label of the non-empty `lines`. */
export function label(...lines) {
  return `"${lines.filter(Boolean).map(text).join('<br/>')}"`;
}
