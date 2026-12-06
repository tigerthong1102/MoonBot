export function isZaloLocalModel(value: string | undefined): value is string {
  return !!value && value.length <= 128 &&
    /^[a-z0-9][a-z0-9._-]{0,63}(?::[a-z0-9][a-z0-9._-]{0,63})?$/.test(value);
}
