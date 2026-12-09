// Roles ordered from least to most powerful. The index is the "rank".
export const ROLES = ['viewer', 'member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const rank = (role: Role): number => ROLES.indexOf(role);

// True when `actual` is at least as powerful as `min`.
export const atLeast = (actual: Role, min: Role): boolean => rank(actual) >= rank(min);

export const isRole = (value: unknown): value is Role =>
  typeof value === 'string' && (ROLES as readonly string[]).includes(value);
