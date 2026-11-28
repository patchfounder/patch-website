export function createInvitationCodeValidator({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  let endpoint = null;
  try {
    const backend = new URL(env.COACH_REGISTRATION_BACKEND_URL || "");
    const permitted = backend.protocol === "https:" || (env.NODE_ENV !== "production"
      && backend.protocol === "http:" && ["localhost", "127.0.0.1"].includes(backend.hostname));
    if (permitted && !backend.username && !backend.password
      && backend.pathname === "/api/integrations/coach-registration" && !backend.search && !backend.hash) {
      endpoint = new URL("/api/integrations/invitation-code/validate", backend);
    }
  } catch (_error) { /* An unconfigured connection reports temporary unavailability. */ }
  const secret = String(env.COACH_REGISTRATION_SECRET || "");
  return async function validateInvitationCode(code) {
    if (!/^[UC][0-9]{1,30}$/.test(code)) return false;
    const unavailable = () => Object.assign(new Error("Invitation codes are temporarily unavailable. Please try again."),
      { code: "invitation_validation_unavailable", statusCode: 503 });
    if (!endpoint || Buffer.byteLength(secret) < 32 || Buffer.byteLength(secret) > 4096) throw unavailable();
    try {
      const response = await fetchImpl(endpoint.href, {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!response.ok) throw unavailable();
      const body = await response.json();
      if (body?.ok !== true || typeof body.valid !== "boolean") throw unavailable();
      return body.valid;
    } catch (_error) {
      throw unavailable();
    }
  };
}
