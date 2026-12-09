// Fetch resolves this URL relative to the application page, including its project subpath.
export async function loadTrackCatalog() {
  const response = await fetch("data/tracks.json");
  if (!response.ok) throw new Error("Failed to load data/tracks.json");
  const data = await response.json();
  return validateTrackData(data);
}

export function validateTrackData(data) {
  if (!data || !Array.isArray(data.tracks)) {
    throw new Error("Track data must contain a tracks array.");
  }
  const ids = new Set();
  const requireString = (trackId, fieldPath, value) => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Track ${trackId}, field ${fieldPath}: must be a non-empty string.`);
    }
  };
  const validateOptionalArray = (track, field, validateItem) => {
    if (!Object.prototype.hasOwnProperty.call(track, field)) return;
    if (!Array.isArray(track[field])) {
      throw new Error(`Track ${track.id}, field ${field}: must be an array when present.`);
    }
    track[field].forEach((item, index) => {
      const fieldPath = `${field}[${index}]`;
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(`Track ${track.id}, field ${fieldPath}: must be an object.`);
      }
      validateItem(track.id, fieldPath, item);
    });
  };

  data.tracks.forEach((track, index) => {
    if (!track || typeof track.id !== "string" || !track.id || typeof track.name !== "string" || !track.name) {
      throw new Error(`Track ${index + 1} is missing a valid ID or name.`);
    }
    if (ids.has(track.id)) throw new Error(`Duplicate track ID: ${track.id}`);
    ids.add(track.id);
    if (track.location && (
      (track.location.latitude !== undefined && typeof track.location.latitude !== "number") ||
      (track.location.longitude !== undefined && typeof track.location.longitude !== "number")
    )) throw new Error(`Track ${track.id} has invalid coordinates.`);

    validateOptionalArray(track, "gallery", (trackId, fieldPath, image) => {
      requireString(trackId, `${fieldPath}.src`, image.src);
      if (typeof image.alt !== "string") {
        throw new Error(`Track ${trackId}, field ${fieldPath}.alt: must be a string.`);
      }
      if (image.active !== undefined && typeof image.active !== "boolean") {
        throw new Error(`Track ${trackId}, field ${fieldPath}.active: must be a boolean when present.`);
      }
    });

    validateOptionalArray(track, "facilities", (trackId, fieldPath, facility) => {
      requireString(trackId, `${fieldPath}.name`, facility.name);
      if (typeof facility.available !== "boolean" && facility.available !== "unknown") {
        throw new Error(`Track ${trackId}, field ${fieldPath}.available: must be a boolean or "unknown".`);
      }
      if (facility.note !== undefined && typeof facility.note !== "string") {
        throw new Error(`Track ${trackId}, field ${fieldPath}.note: must be a string when present.`);
      }
    });

    validateOptionalArray(track, "externalLinks", (trackId, fieldPath, link) => {
      requireString(trackId, `${fieldPath}.label`, link.label);
      requireString(trackId, `${fieldPath}.url`, link.url);
    });
  });
  return data.tracks;
}
