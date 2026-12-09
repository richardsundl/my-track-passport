/** Ensure a page-level operation token is released on every exit path. */
export async function withPageOperationToken(api, token, operation) {
  if (!api || typeof api.endPageOperation !== "function" || !token || typeof operation !== "function") {
    throw new TypeError("A managed page token, API and operation callback are required.");
  }
  try { return await operation(); }
  finally { api.endPageOperation(token); }
}
