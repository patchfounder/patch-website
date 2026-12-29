const COACH_APPLICATION_URL = 'https://www.patch.app/coach-application/';

export function mountLegacyApplicationRedirect(app) {
  app.get(/^\/application\/?$/, (_req, res) => res.redirect(301, COACH_APPLICATION_URL));
}
