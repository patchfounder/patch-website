import { APP_STORE_URL } from '../app-store.js';

export default function Footer({
  hideColumns = false,
  logoSrc = '/patch-logo-2.png',
}) {
  return (
    <footer className={`site-footer ${hideColumns ? 'site-footer-compact' : ''}`}>
      <div className="page-shell footer-main">
        <div className="footer-brand">
          <a className="brand-footer" href="https://www.patch.app/#top" aria-label="Patch home">
            <img className="footer-logo" src={logoSrc} alt="Patch" />
          </a>
          <p>The speaking coach for lawyers</p>
          <small>
            Short, focused speaking sessions for lawyers who want their
            voice to match the quality of their work.
          </small>
        </div>
        {!hideColumns && (
          <div className="footer-links">
            <div>
              <strong>Product</strong>
              <a href="https://www.patch.app/#product">How it works</a>
              <a href={APP_STORE_URL}>The app</a>
              <a href="https://www.patch.app/#pricing">Pricing</a>
            </div>
            <div>
              <strong>Patch</strong>
              <a href="https://www.patch.app/#testimonials">Members</a>
              <a href="https://www.patch.app/#firms">For firms</a>
              <a href="https://os.patch.app/admin-login">Admin</a>
            </div>
            <div>
              <strong>Legal</strong>
              <a href="https://www.patch.app/legal/">Privacy</a>
              <a href="https://www.patch.app/legal/">Terms</a>
            </div>
          </div>
        )}
      </div>
      <div className="page-shell footer-bottom">
        <span>© 2026 Patch App LLC, all rights reserved.</span>
        <span>Designed exclusively for global legal professionals</span>
      </div>
    </footer>
  );
}
