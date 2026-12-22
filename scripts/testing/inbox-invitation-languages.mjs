import registry from "../../shared/localization/registry.json" with { type: "json" };

export const invitationLanguages = Object.fromEntries(registry.map(({ id, native }) => [id, native]));
