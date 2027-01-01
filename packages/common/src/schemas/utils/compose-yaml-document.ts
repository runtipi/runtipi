import {
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  Scalar,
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

const hasOwn = (value: UnknownRecord, key: string) => Object.prototype.hasOwnProperty.call(value, key);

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

const splitKeyValue = (value: string) => {
  const separator = value.indexOf('=');
  return separator === -1 ? ([value, null] as const) : ([value.slice(0, separator), value.slice(separator + 1)] as const);
};

const isServiceFieldPath = (path: AlignPath) => {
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

const isEnvironmentFieldPath = (path: AlignPath) => path[path.length - 1] === 'environment' && isServiceFieldPath(path);

function alignMapFromArray(original: UnknownRecord, updated: string[], environment = false) {
  const updatedValues = new Map<string, string | null>();
  for (const item of updated) {
    const [key, value] = splitKeyValue(item);
    updatedValues.set(key, environment ? value : (value ?? ''));
  }

  const keys = [
    ...Object.keys(original).filter((key) => updatedValues.has(key)),
    ...Array.from(updatedValues.keys()).filter((key) => !hasOwn(original, key)),
  ];
  const entries = keys.map((key) => {
    const valueString = updatedValues.get(key) ?? (environment ? null : '');
    const originalValue = original[key];
    const keepOriginal =
      hasOwn(original, key) &&
      (environment
        ? valueString === null
          ? originalValue === null
          : originalValue !== null && originalValue !== undefined && String(originalValue) === valueString
        : String(originalValue) === valueString);
    const value = keepOriginal ? originalValue : valueString;
    return [key, value] as const;
  });
  const result = Object.fromEntries(entries);
  return deepEqual(original, result) ? original : result;
}

function alignArrayFromMap(original: unknown[], updated: UnknownRecord, environment = false) {
  const result: unknown[] = [];
  const usedKeys = new Set<string>();

  for (const originalItem of original) {
    const originalString = String(originalItem);
    const [key] = splitKeyValue(originalString);
    if (!hasOwn(updated, key)) continue;
    usedKeys.add(key);
    const updatedValue = updated[key];
    const updatedItem = environment && (updatedValue === null || updatedValue === undefined) ? key : `${key}=${String(updatedValue)}`;
    result.push(originalString === updatedItem ? originalItem : updatedItem);
  }

  for (const key of Object.keys(updated)) {
    if (usedKeys.has(key)) continue;
    const value = updated[key];
    result.push(environment && (value === null || value === undefined) ? key : `${key}=${String(value)}`);
  }

  return deepEqual(original, result) ? original : result;
}

function alignValue(original: unknown, updated: unknown, path: AlignPath): unknown {
  if (deepEqual(original, updated)) return original;

  if (isServiceFieldPath(path)) {
    const environment = isEnvironmentFieldPath(path);
    if (isPlainObject(original) && isStringArray(updated)) return alignMapFromArray(original, updated, environment);
    if (Array.isArray(original) && isPlainObject(updated)) return alignArrayFromMap(original, updated, environment);
  }

  if (isPlainObject(original) && isPlainObject(updated)) {
    const entries = Object.keys(updated).map((key) => [key, alignValue(original[key], updated[key], [...path, key])] as const);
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

const getAnchor = (value: unknown) => {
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

const isMergePair = (value: unknown) => {
  if (!isPair(value) || !isScalar(value.key)) return false;
  const key = value.key;
  return typeof key.value === 'symbol' && key.value.description === '<<';
};

const pairKey = (pair: Pair<unknown, unknown>) => {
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

const findExplicitPair = (map: YAMLMap, key: string) => {
  for (const pair of map.items) {
    if (!isPair(pair) || isMergePair(pair)) continue;
    if (pairKey(pair) === key) return pair;
  }
  return undefined;
};

const quoteLiteralMergeKey = (pair: Pair<unknown, unknown>) => {
  if (typeof pair.key === 'string' && pair.key === '<<') pair.key = new Scalar(pair.key);
  if (!isScalar(pair.key) || typeof pair.key.value !== 'string' || pair.key.value !== '<<') return;
  if (!pair.key.type || pair.key.type === 'PLAIN') pair.key.type = 'QUOTE_DOUBLE';
};

const createYamlNode = (value: unknown, doc: YamlDocument) => {
  const node = doc.createNode(value) as Node;
  visit(node, {
    Pair: (_key, pair) => quoteLiteralMergeKey(pair),
  });
  return node;
};

function collectInheritedValues(map: YAMLMap, doc: YamlDocument) {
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

function collectAnchors(value: unknown, anchors: Set<Node>, preservedNode: Node | null = null) {
  if (isPair(value)) {
    collectAnchors(value.key, anchors, preservedNode);
    collectAnchors(value.value, anchors, preservedNode);
    return;
  }
  if (!isNode(value) || isAlias(value)) return;
  if (value.anchor && value !== preservedNode) anchors.add(value);
  if (isMap(value) || isSeq(value)) {
    for (const item of value.items) collectAnchors(item, anchors, preservedNode);
  }
}

function materializeAliasesForRemoval(removed: unknown, doc: YamlDocument, preservedNode: Node | null = null) {
  const anchors = new Set<Node>();
  collectAnchors(removed, anchors, preservedNode);
  if (anchors.size === 0) return;

  visit(doc, {
    Pair: (_key, pair) => {
      if (pair === removed) return visit.SKIP;
    },
    Node: (_key, node) => {
      if (node === removed) return visit.SKIP;
    },
    Alias: (_key, alias) => {
      const resolved = alias.resolve(doc);
      if (!resolved || !anchors.has(resolved)) return;
      const replacement = createYamlNode(resolved.toJS(doc), doc);
      replacement.comment = alias.comment;
      replacement.commentBefore = alias.commentBefore;
      replacement.spaceBefore = alias.spaceBefore;
      return replacement;
    },
  });
}

function replaceWithValue(oldValue: unknown, value: unknown, doc: YamlDocument) {
  const replacement = createYamlNode(value, doc);
  const oldNode = isNode(oldValue) ? oldValue : null;
  const preservedNode = oldNode && !isAlias(oldNode) && !isAlias(replacement) ? oldNode : null;
  materializeAliasesForRemoval(oldValue, doc, preservedNode);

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

function reconcileMap(map: YAMLMap, target: UnknownRecord, doc: YamlDocument) {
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
    const mapKey = key === '<<' ? createYamlNode(key, doc) : key;
    if (isScalar(mapKey) && typeof mapKey.value === 'string' && mapKey.value === '<<') mapKey.type = 'QUOTE_DOUBLE';
    map.set(mapKey, createYamlNode(targetValue, doc));
  }

  for (let index = map.items.length - 1; index >= 0; index--) {
    const pair = map.items[index];
    if (!isPair(pair) || isMergePair(pair)) continue;
    const key = pairKey(pair);
    if (key !== undefined && !hasOwn(target, key)) {
      materializeAliasesForRemoval(pair, doc);
      map.items.splice(index, 1);
    }
  }

  const inheritedAfter = collectInheritedValues(map, doc);
  if (Object.keys(inheritedAfter).some((key) => !hasOwn(target, key))) {
    return replaceWithValue(map, target, doc);
  }

  return map;
}

function reconcileValue(value: unknown, target: unknown, doc: YamlDocument) {
  const current = resolvedValue(value, doc);
  if (deepEqual(current, target)) {
    if (value === null || value === undefined) return null;
    return isNode(value) ? value : createYamlNode(value, doc);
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

const isExtensionDefinition = (key: string) => key.startsWith('x-') && key !== 'x-runtipi';

function reconcileDocument(doc: YamlDocument, updated: unknown) {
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
export const parseComposeYaml = (text: string) => parse(text, { merge: true });

/** True if the YAML text uses anchors, aliases or `<<` merge keys. */
export const hasYamlExtensions = (text: string) => {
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

const stringifyDocument = (doc: YamlDocument) => {
  const schema = doc.schema;
  const stringifySchema = schema.clone();
  const mergeTagIndex = stringifySchema.tags.findIndex((tag) => tag.tag === 'tag:yaml.org,2002:merge');
  if (mergeTagIndex !== -1) {
    const mergeTag = stringifySchema.tags[mergeTagIndex];
    if (mergeTag) {
      stringifySchema.tags[mergeTagIndex] = {
        ...mergeTag,
        identify: (value: unknown) => typeof value === 'symbol' && value.description === '<<',
      } as typeof mergeTag;
    }
  }

  visit(doc.contents, {
    Pair: (_key, pair) => quoteLiteralMergeKey(pair),
  });

  doc.schema = stringifySchema;
  try {
    return doc.toString({ nullStr: '' });
  } finally {
    doc.schema = schema;
  }
};

/**
 * Apply `updated` (a plain, fully resolved object) onto `originalText` with minimal changes,
 * preserving anchors, aliases, merge keys, comments and key order wherever the resolved value is unchanged.
 * Returns the new YAML text.
 */
export const patchComposeYaml = (originalText: string, updated: unknown) => {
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
  return stringifyDocument(doc);
};

/**
 * Re-shape `updated` to match the representation used in `original` where the values are semantically equal,
 * so that patchComposeYaml keeps unchanged parts (and their aliases) untouched.
 */
export const alignComposeToOriginal = (original: unknown, updated: unknown) => alignValue(original, updated, []);
