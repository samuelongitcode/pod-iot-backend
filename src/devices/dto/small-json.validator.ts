import { registerDecorator, ValidationOptions } from 'class-validator';

function depth(value: unknown, level = 0): number {
  if (value === null || typeof value !== 'object') return level;
  const children = Object.values(value as Record<string, unknown>);
  return children.length ? Math.max(...children.map((c) => depth(c, level + 1))) : level + 1;
}

/** Plain JSON object, at most `maxBytes` serialised and `maxDepth` levels deep (metadata abuse guard). */
export function IsSmallJsonObject(maxBytes = 4096, maxDepth = 4, options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isSmallJsonObject',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a JSON object of at most ${maxBytes} bytes and ${maxDepth} levels`,
        ...options,
      },
      validator: {
        validate(value: unknown) {
          if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
          return Buffer.byteLength(JSON.stringify(value)) <= maxBytes && depth(value) <= maxDepth;
        },
      },
    });
}
