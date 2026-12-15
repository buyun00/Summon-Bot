export function validateAgainst(schema, input, path = '') {
  const at = path || 'arguments';
  if (schema.anyOf) {
    const errs = [];
    for (const item of schema.anyOf) {
      const err = validateAgainst(item, input, path);
      if (!err) return null;
      errs.push(err);
    }
    if (input && typeof input === 'object' && !Array.isArray(input) && typeof input.kind === 'string') {
      const allowedKinds = schema.anyOf.flatMap(item => item?.properties?.kind?.enum || []);
      if (allowedKinds.length && !allowedKinds.includes(input.kind)) {
        return `${path ? `${path}.kind` : 'kind'} expected one of [${[...new Set(allowedKinds)].join(', ')}], got ${JSON.stringify(input.kind)}`;
      }
    }
    return errs[0] || `${at} did not match any allowed format`;
  }
  if (schema.enum) {
    return schema.enum.includes(input) ? null : `${at} expected one of [${schema.enum.join(', ')}], got ${JSON.stringify(input)}`;
  }
  switch (schema.type) {
    case 'object': {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return `${at} must be an object`;
      for (const key of schema.required || []) {
        if (!Object.hasOwn(input, key)) return `missing required field "${path ? `${path}.${key}` : key}"`;
      }
      for (const key of Object.keys(input)) {
        const childPath = path ? `${path}.${key}` : key;
        if (schema.properties && Object.hasOwn(schema.properties, key)) {
          const err = validateAgainst(schema.properties[key], input[key], childPath);
          if (err) return err;
        } else if (schema.additionalProperties !== true) {
          return `unknown field "${childPath}"`;
        }
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(input)) return `${at} must be an array`;
      if (input.length > 1000) return `${at} exceeds max length 1000`;
      for (let i = 0; i < input.length; i++) {
        const err = validateAgainst(schema.items, input[i], `${path}[${i}]`);
        if (err) return err;
      }
      return null;
    }
    case 'integer':
      return Number.isSafeInteger(input) && input >= schema.minimum && input <= (schema.maximum ?? Number.MAX_SAFE_INTEGER)
        ? null
        : `${at} must be an integer >= ${schema.minimum}${schema.maximum != null ? ` and <= ${schema.maximum}` : ''}`;
    case 'number':
      return typeof input === 'number' && Number.isFinite(input) ? null : `${at} must be a finite number`;
    case 'string': return typeof input === 'string' ? null : `${at} must be a string`;
    case 'boolean': return typeof input === 'boolean' ? null : `${at} must be a boolean`;
    case 'null': return input === null ? null : `${at} must be null`;
    default: return null;
  }
}
