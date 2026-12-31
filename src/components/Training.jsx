import { useEffect } from 'react';
import './Training.css';

const CALL_MANUAL_URL = 'https://www.patch.app/training/patch-call-process.pdf';

export default function Training() {
  useEffect(() => {
    const previousTitle = document.title;
    const robotsMeta = document.querySelector('meta[name="robots"]');
    const previousRobotsContent = robotsMeta?.getAttribute('content');
    const routeRobotsMeta = robotsMeta || document.createElement('meta');

    routeRobotsMeta.setAttribute('name', 'robots');
    routeRobotsMeta.setAttribute('content', 'noindex, nofollow');

    if (!robotsMeta) {
      document.head.appendChild(routeRobotsMeta);
    }

    document.title = 'How to deliver a Patch Call in 7 steps | Patch';

    return () => {
      document.title = previousTitle;

      if (!robotsMeta) {
        routeRobotsMeta.remove();
      } else if (previousRobotsContent !== null) {
        robotsMeta.setAttribute('content', previousRobotsContent);
      } else {
        robotsMeta.removeAttribute('content');
      }
    };
  }, []);

  return (
    <div className="call-training-page">
      <main className="call-training-shell">
        <header className="call-training-heading">
          <img className="call-training-logo" src="/patch-logo-2.png" alt="Patch" />
          <h1>How to deliver a Patch Call in 7 steps</h1>
          <p>Watch the video, then download your call guide.</p>
        </header>

        <section className="call-training-video" aria-label="Training video">
          <iframe
            src="https://www.youtube-nocookie.com/embed/KLXFHB4zVMI?rel=0&playsinline=1"
            title="How to Deliver a Patch Call in 7 Steps"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            width="1280"
            height="720"
          />
        </section>

        <section className="call-training-download" aria-label="Printable call guide">
          <p className="call-training-print-note">
            Print this one-page guide and keep it beside you during your calls.
          </p>
          <a
            className="call-training-pdf-link"
            href={CALL_MANUAL_URL}
            download="Patch Call Process.pdf"
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="call-training-pdf-label">Download PDF</span>
            <span className="call-training-pdf-url">{CALL_MANUAL_URL}</span>
          </a>
          <p className="call-training-file-meta">PDF · 1 page · 303 KB</p>
        </section>

        <footer className="call-training-footer">Patch · Coach training</footer>
      </main>
    </div>
  );
}
