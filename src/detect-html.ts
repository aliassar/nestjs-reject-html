import { Readable } from 'node:stream';

/**
 * The places where the HTML tokenizer leaves plain text: `<` followed by a
 * letter, `/`, `!` or `?`. So "a < b" and "<3" are fine, "<img" is not, even
 * without a closing ">".
 */
const MARKUP = /<[a-z/!?]/i;

export type Path = readonly string[];

interface Node {
  readonly value: unknown;
  readonly key?: string;
  readonly parent?: Node;
  /** Accepted fields that still match, cut down to the part below this node. */
  readonly allowed: readonly Path[];
}

const pathOf = (node: Node | undefined) => {
  const path: string[] = [];
  for (; node?.key !== undefined; node = node.parent) path.push(node.key);
  return path.reverse();
};

/** Path of a string (or key) that contains markup, else undefined. */
export function findHtml(root: unknown, allowed: readonly Path[] = []): Path | undefined {
  // A loop instead of recursion, and no path copies: the sender controls the depth.
  const queue: Node[] = [{ value: root, allowed }];
  const seen = new Set<object>();
  for (let node = queue.pop(); node; node = queue.pop()) {
    const { value, allowed } = node;
    if (allowed.some(rest => rest.length === 0)) continue;
    if (typeof value === 'string') {
      if (MARKUP.test(value)) return pathOf(node);
    } else if (typeof value === 'object' && value !== null && !ArrayBuffer.isView(value) && !(value instanceof Readable)) {
      // An object can only repeat outside JSON. Accepted fields differ by path, so check it again there.
      if (allowed.length === 0) {
        if (seen.has(value)) continue;
        seen.add(value);
      }
      for (const key of Object.keys(value)) {
        // The path of the parent, so that the error never repeats the markup.
        if (MARKUP.test(key)) return pathOf(node);
        const child = (value as Record<string, unknown>)[key];
        // The parts of a @fastify/multipart body refer back to the whole body.
        if (child === root) continue;
        queue.push({
          value: child,
          key,
          parent: node,
          allowed: allowed.filter(([part]) => part === '*' || part === key).map(rest => rest.slice(1)),
        });
      }
    }
  }
  return undefined;
}
