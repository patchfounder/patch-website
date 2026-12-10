export const COACH_LINKEDIN_PAGE_URL = "https://www.linkedin.com/company/patchapp/";

export function coachOpportunityDestination(value) {
  if (typeof value !== "string" || !value.trim()) return COACH_LINKEDIN_PAGE_URL;
  const destination = value.trim();
  try {
    const url = new URL(destination);
    if (
      url.protocol !== "https:"
      || url.hostname !== "www.linkedin.com"
      || url.username || url.password || url.port || url.search || url.hash
      || !/^https:\/\/www\.linkedin\.com\/jobs\/view\/[0-9]+\/?$/.test(destination)
    ) return COACH_LINKEDIN_PAGE_URL;
    return url.href;
  } catch {
    return COACH_LINKEDIN_PAGE_URL;
  }
}

export function mountCoachOpportunityRoute(app, { env = process.env } = {}) {
  // Snapshot server configuration at startup; no request input selects a target.
  const destination = coachOpportunityDestination(env.COACH_LINKEDIN_JOB_URL);
  app.get(/^\/coach-opportunity\/?$/, (_req, res) => {
    res.set({
      "Cache-Control": "no-store, no-cache, max-age=0, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });
    return res.redirect(302, destination);
  });
}
