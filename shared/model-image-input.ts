/** Absence of provider metadata differs from an explicit text-only listing. */
export function advertisedImageInput(row: unknown): boolean | undefined {
  if (!row || typeof row !== "object") return undefined;
  const card = row as {
    architecture?: { input_modalities?: unknown };
    input_modalities?: unknown;
    capabilities?: { vision?: unknown };
  };
  const inputs = card.architecture?.input_modalities ?? card.input_modalities;
  if (Array.isArray(inputs)) return inputs.includes("image");
  return typeof card.capabilities?.vision === "boolean" ? card.capabilities.vision : undefined;
}
