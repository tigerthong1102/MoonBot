export const dbNow = "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";

export function sessionExpiry(alias: string) {
  return `CASE typeof(${alias}.expiresAt) WHEN 'integer' THEN ${alias}.expiresAt
    ELSE CAST((julianday(${alias}.expiresAt)-2440587.5)*86400000 AS INTEGER) END`;
}
