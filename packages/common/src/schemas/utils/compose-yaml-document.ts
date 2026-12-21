import {
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parse,
  parseDocument,
  stringify,
  visit,
  type Document,
  type Node,
  type Pair,
  type YAMLMap,
} from 'yaml';

type YamlDocument = Document<Node, boolean>;
type UnknownRecord = Record<string, unknown>;
type AlignPath = ReadonlyArray<string | number>;
type CoerciblePrimitive = string | number | boolean;

const hasOwn = (value: UnknownRecord, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function isPlainObject(value: unknown): value is UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function deepEqual(original: unknown, updated: unknown): boolean {
  if (Object.is(original, updated)) return true;

  if (Array.isArray(original) || Array.isArray(updated)) {
    if (!Array.isArray(original) || !Array.isArray(updated) || original.length !== updated.length) return false;
    return original.every((value, index) => deepEqual(value, updated[index]));
  }

  if (isPlainObject(original) || isPlainObject(updated)) {
    if (!isPlainObject(original) || !isPlainObject(updated)) return false;
    const originalKeys = Object.keys(original);
    const updatedKeys = Object.keys(updated);
    if (originalKeys.length !== updatedKeys.length) return false;
    return originalKeys.every((key) => hasOwn(updated, key) && deepEqual(original[key], updated[key]));
  }

  return false;
}

const isCoerciblePrimitive = (value: unknown): value is CoerciblePrimitive =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

const splitKeyValue = (value: string): [string, string] => {
  const separator = value.indexOf('=');
  return separator === -1 ? [value, ''] : [value.slice(0, separator), value.slice(separator + 1)];
};

const isServiceFieldPath = (path: AlignPath): boolean => {
  const field = path[path.length - 1];
  if (field !== 'environment' && field !== 'labels') return false;

  const parent = path.slice(0, -1);
  if (parent.length === 2 && parent[0] === 'services' && typeof parent[1] === 'string') return true;

  return (
    parent.length === 5 &&
    parent[0] === 'x-runtipi' &&
    parent[1] === 'overrides' &&
    typeof parent[2] === 'number' &&
    parent[3] === 'services' &&
    typeof parent[4] === 'string'
  );
};

function alignMapFromArray(original: UnknownRecord, updated: string[]): unknown {
  const updatedValues = new Map<string, string>();
  for (const item of updated) {
    const [key, value] = splitKeyValue(item);
    updatedValues.set(key, value);
  }

  const keys = [
    ...Object.keys(original).filter((key) => updatedValues.has(key)),
    ...Array.from(updatedValues.keys()).filter((key) => !hasOwn(original, key)),
  ];
  const entries = keys.map((key): [string, unknown] => {
    const valueString = updatedValues.get(key) ?? '';
    const value = hasOwn(original, key) && String(original[key]) === valueString ? original[key] : valueString;
    return [key, value];
  });
  const result = Object.fromEntries(entries);
  return deepEqual(original, result) ? original : result;
}

function alignArrayFromMap(original: unknown[], updated: UnknownRecord): unknown {
  const result: unknown[] = [];
  const usedKeys = new Set<string>();

  for (const originalItem of original) {
    const originalString = String(originalItem);
    const [key] = splitKeyValue(originalString);
    if (!hasOwn(updated, key)) continue;
    usedKeys.add(key);
    const updatedItem = `${key}=${String(updated[key])}`;
    result.push(originalString === updatedItem ? originalItem : updatedItem);
  }

  for (const key of Object.keys(updated)) {
    if (!usedKeys.has(key)) result.push(`${key}=${String(updated[key])}`);
  }

  return deepEqual(original, result) ? original : result;
}

function alignValue(original: unknown, updated: unknown, path: AlignPath): unknown {
  if (deepEqual(original, updated)) return original;

  if (isServiceFieldPath(path)) {
    if (isPlainObject(original) && isStringArray(updated)) return alignMapFromArray(original, updated);
    if (Array.isArray(original) && isPlainObject(updated)) return alignArrayFromMap(original, updated);
  }

  if (isPlainObject(original) && isPlainObject(updated)) {
    const entries = Object.keys(updated).map((key): [string, unknown] => [key, alignValue(original[key], updated[key], [...path, key])]);
    const result = Object.fromEntries(entries);
    return deepEqual(original, result) ? original : result;
  }

  if (Array.isArray(original) && Array.isArray(updated) && original.length === updated.length) {
    const result = original.map((value, index) => alignValue(value, updated[index], [...path, index]));
    return deepEqual(original, result) ? original : result;
  }

  if (isCoerciblePrimitive(original) && isCoerciblePrimitive(updated) && typeof original !== typeof updated && String(original) === String(updated)) {
    return original;
  }

  return updated;
}

const getAnchor = (value: unknown): string | undefined => {
  if (isNode(value) && !isAlias(value)) return value.anchor;
  return undefined;
};

function resolvedValue(value: unknown, doc: YamlDocument, seen: Set<Node> = new Set()): unknown {
  if (isAlias(value)) {
    if (seen.has(value)) return undefined;
    seen.add(value);
    const resolved = value.resolve(doc);
    return resolved ? resolvedValue(resolved, doc, seen) : undefined;
  }
  if (isNode(value)) return value.toJS(doc) as unknown;
  return value;
}

const isMergePair = (value: unknown): boolean => {
  if (!isPair(value) || !isScalar(value.key)) return false;
  const key = value.key;
  return key.value === '<<' || key.source === '<<' || (typeof key.value === 'symbol' && key.value.description === '<<');
};

const pairKey = (pair: Pair<unknown, unknown>): string | undefined => {
  const key = pair.key;
  if (isScalar(key)) {
    if (typeof key.value === 'string') return key.value;
    if (typeof key.value === 'number' || typeof key.value === 'boolean' || typeof key.value === 'bigint') {
      return String(key.value);
    }
    return undefined;
  }
  if (typeof key === 'string') return key;
  if (typeof key === 'number' || typeof key === 'boolean' || typeof key === 'bigint') return String(key);
  return undefined;
};

const findExplicitPair = (map: YAMLMap, key: string): Pair<unknown, unknown> | undefined => {
  for (const pair of map.items) {
    if (!isPair(pair) || isMergePair(pair)) continue;
    if (pairKey(pair) === key) return pair;
  }
  return undefined;
};

function collectInheritedValues(map: YAMLMap, doc: YamlDocument): UnknownRecord {
  const sources: unknown[] = [];
  for (const pair of map.items) {
    if (!isMergePair(pair)) continue;
    if (isSeq(pair.value)) {
      for (const item of pair.value.items) sources.push(resolvedValue(item, doc));
    } else {
      sources.push(resolvedValue(pair.value, doc));
    }
  }

  const inherited: UnknownRecord = {};
  for (let index = sources.length - 1; index >= 0; index--) {
    const source = sources[index];
    if (!isPlainObject(source)) continue;
    for (const key of Object.keys(source)) inherited[key] = source[key];
  }
  return inherited;
}

function replaceWithValue(oldValue: unknown, value: unknown, doc: YamlDocument): Node {
  const replacement = doc.createNode(value) as Node;
  const oldNode = isNode(oldValue) ? oldValue : null;

  if (oldNode) {
    replacement.comment = oldNode.comment;
    replacement.commentBefore = oldNode.commentBefore;
    replacement.spaceBefore = oldNode.spaceBefore;
    if (!isAlias(oldNode) && !isAlias(replacement)) {
      replacement.anchor = oldNode.anchor;
      if (isScalar(oldNode) && isScalar(replacement) && oldNode.type) replacement.type = oldNode.type;
    }
  }

  return replacement;
}

function reconcileMap(map: YAMLMap, target: UnknownRecord, doc: YamlDocument): Node {
  const inheritedBefore = collectInheritedValues(map, doc);
  if (Object.keys(inheritedBefore).some((key) => !hasOwn(target, key))) {
    return replaceWithValue(map, target, doc);
  }

  for (const key of Object.keys(target)) {
    const targetValue = target[key];
    const explicitPair = findExplicitPair(map, key);
    if (explicitPair) {
      explicitPair.value = reconcileValue(explicitPair.value, targetValue, doc);
      continue;
    }

    const inherited = collectInheritedValues(map, doc);
    if (hasOwn(inherited, key) && deepEqual(inherited[key], targetValue)) continue;
    map.set(key, doc.createNode(targetValue) as Node);
  }

  for (let index = map.items.length - 1; index >= 0; index--) {
    const pair = map.items[index];
    if (!isPair(pair) || isMergePair(pair)) continue;
    const key = pairKey(pair);
    if (key !== undefined && !hasOwn(target, key)) map.items.splice(index, 1);
  }

  const inheritedAfter = collectInheritedValues(map, doc);
  if (Object.keys(inheritedAfter).some((key) => !hasOwn(target, key))) {
    return replaceWithValue(map, target, doc);
  }

  return map;
}

function reconcileValue(value: unknown, target: unknown, doc: YamlDocument): Node | null {
  const current = resolvedValue(value, doc);
  if (deepEqual(current, target)) {
    if (value === null || value === undefined) return null;
    return isNode(value) ? value : (doc.createNode(value) as Node);
  }

  if (isMap(value) && isPlainObject(target)) return reconcileMap(value, target, doc);

  if (isSeq(value) && Array.isArray(target)) {
    if (value.items.length !== target.length) return replaceWithValue(value, target, doc);
    for (let index = 0; index < value.items.length; index++) {
      value.items[index] = reconcileValue(value.items[index], target[index], doc);
    }
    return value;
  }

  return replaceWithValue(value, target, doc);
}

const isExtensionDefinition = (key: string): boolean => key.startsWith('x-') && key !== 'x-runtipi';

function reconcileDocument(doc: YamlDocument, updated: unknown): void {
  const root = doc.contents;
  if (isMap(root) && isPlainObject(updated)) {
    for (const pair of root.items) {
      if (!isPair(pair)) continue;
      const key = pairKey(pair);
      if (key === undefined || !isExtensionDefinition(key) || !hasOwn(updated, key)) continue;
      pair.value = reconcileValue(pair.value, updated[key], doc);
    }
  }

  doc.contents = reconcileValue(doc.contents, updated, doc);
}

/** Parse compose YAML text, resolving anchors, aliases and `<<` merge keys. */
export const parseComposeYaml = (text: string): unknown => parse(text, { merge: true });

/** True if the YAML text uses anchors, aliases or `<<` merge keys. */
export const hasYamlExtensions = (text: string): boolean => {
  try {
    const doc = parseDocument(text, { merge: true }) as YamlDocument;
    if (doc.errors.length > 0) return false;

    let found = false;
    visit(doc.contents, {
      Node: (_key, node) => {
        if (isAlias(node) || getAnchor(node) !== undefined) found = true;
      },
      Pair: (_key, pair) => {
        if (isMergePair(pair)) found = true;
      },
    });
    return found;
  } catch {
    return false;
  }
};

/**
 * Apply `updated` (a plain, fully resolved object) onto `originalText` with minimal changes,
 * preserving anchors, aliases, merge keys, comments and key order wherever the resolved value is unchanged.
 * Returns the new YAML text.
 */
export const patchComposeYaml = (originalText: string, updated: unknown): string => {
  if (originalText.trim() === '') return stringify(updated, { nullStr: '' });

  let doc: YamlDocument;
  try {
    doc = parseDocument(originalText, { merge: true }) as YamlDocument;
  } catch {
    return stringify(updated, { nullStr: '' });
  }

  if (doc.errors.length > 0) return stringify(updated, { nullStr: '' });
  if (deepEqual(resolvedValue(doc.contents, doc), updated)) return originalText;

  reconcileDocument(doc, updated);
  return doc.toString({ nullStr: '' });
};

/**
 * Re-shape `updated` to match the representation used in `original` where the values are semantically equal,
 * so that patchComposeYaml keeps unchanged parts (and their aliases) untouched.
 */
export const alignComposeToOriginal = (original: unknown, updated: unknown): unknown => alignValue(original, updated, []);
