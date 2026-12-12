// Writer epoch is independent of IDB schema and release identity.
export const WRITER_COMPATIBILITY = 1;

export function compatibilityState(value) {
  if (!value || !Object.hasOwn(value, "writerCompatibility")) return "UNFENCED";
  return value.writerCompatibility === WRITER_COMPATIBILITY ? "COMPATIBLE" : "INCOMPATIBLE";
}

export function requireCompatibleWriter(value) {
  const state = compatibilityState(value);
  if (state !== "COMPATIBLE") {
    throw Object.assign(new Error(state === "UNFENCED"
      ? "Explicit writer fence activation is required for this source."
      : "This release cannot write to the current storage epoch. Reload a compatible release."),
      { code: state === "UNFENCED" ? "WRITER_ACTIVATION_REQUIRED" : "WRITER_INCOMPATIBLE", commitState: "NOT_COMMITTED" });
  }
}
