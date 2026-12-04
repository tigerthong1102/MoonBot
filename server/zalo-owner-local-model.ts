export function isZaloLocalModel(value: string | undefined): value is string {
  return !!value && value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(value);
}
