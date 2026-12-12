import { useEffect, useId, useRef, useState } from 'react';
import './PatchChat.css';

const STARTERS = [
  'What happens on my first Patch Call?',
  'Can I try Patch before choosing a plan?',
  'How could Patch work for my law firm?',
];
const QUESTION_LIMIT = 800;
const REPLY_LIMIT = 2500;
const CONTEXT_LIMIT = 8;
const TRANSCRIPT_LIMIT = 40;
const PUBLIC_LINKS = new Set([
  'https://www.patch.app/#pricing',
  'https://www.patch.app/#firms',
  'https://www.patch.app/',
  'https://apps.apple.com/app/id6806283919',
]);
const CHAT_ERROR = 'ChatGPT couldn’t answer right now. Please try again.';

function displayReply(text) {
  return text.split(/(https:\/\/[^\s<>]+)/g).map((part, index) => {
    const href = part.replace(/[),.!?;:]+$/, '');
    return PUBLIC_LINKS.has(href) ? (
      <span key={index}>
        <a href={href} target="_blank" rel="noopener noreferrer">{href}</a>{part.slice(href.length)}
      </span>
    ) : part;
  });
}

function scrollTranscript(transcript) {
  if (transcript) transcript.scrollTop = transcript.scrollHeight;
}

function containDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const dialog = event.currentTarget;
  const controls = [...dialog.querySelectorAll('button:enabled, a[href], textarea:enabled, [tabindex="0"]')];
  const first = controls[0];
  const last = controls.at(-1);
  const active = document.activeElement;
  if (!dialog.contains(active) || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

function lockPageScroll() {
  const page = document.body;
  const { scrollX, scrollY } = window;
  const styles = { position: 'fixed', top: `-${scrollY}px`, left: `-${scrollX}px`, width: '100%' };
  const previousStyles = Object.keys(styles).map(property => [property, page.style[property]]);
  Object.assign(page.style, styles);
  return () => {
    for (const [property, value] of previousStyles) page.style[property] = value;
    window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
  };
}

function followVisualViewport(dialog) {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};

  const update = () => {
    dialog.style.setProperty('--patch-chat-viewport-height', `${viewport.height}px`);
    dialog.style.setProperty('--patch-chat-viewport-top', `${viewport.offsetTop}px`);
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    dialog.style.removeProperty('--patch-chat-viewport-height');
    dialog.style.removeProperty('--patch-chat-viewport-top');
  };
}

export default function PatchChat() {
  const dialogId = useId();
  const headingId = `${dialogId}-title`;
  const questionId = `${dialogId}-question`;
  const noteId = `${dialogId}-note`;
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const closeRef = useRef(null);
  const transcriptRef = useRef(null);
  const releaseDialogRef = useRef(null);
  const requestRef = useRef(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // The homepage renders the fragment target after the browser loads the HTML.
    if (window.location.hash === '#ask-chatgpt') {
      document.getElementById('ask-chatgpt')?.scrollIntoView({ behavior: 'instant' });
    }
  }, []);

  useEffect(() => () => {
    requestRef.current?.abort();
    releaseDialogRef.current?.();
  }, []);

  useEffect(() => {
    if (dialogRef.current?.open) scrollTranscript(transcriptRef.current);
  }, [messages, pendingQuestion]);

  function openChat() {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;

    dialog.showModal();
    const unlockScroll = lockPageScroll();
    const stopFollowingViewport = followVisualViewport(dialog);
    releaseDialogRef.current = () => {
      stopFollowingViewport();
      unlockScroll();
    };
    closeRef.current?.focus({ preventScroll: true });
    scrollTranscript(transcriptRef.current);
  }

  function finishClosing() {
    releaseDialogRef.current?.();
    releaseDialogRef.current = null;
    triggerRef.current?.focus({ preventScroll: true });
  }

  async function ask(rawQuestion, clearDraft) {
    const question = rawQuestion.trim();
    if (!question || requestRef.current) return;

    const controller = new AbortController();
    requestRef.current = controller;
    const userMessage = { role: 'user', content: question };
    setPendingQuestion(question);
    setSending(true);
    setError('');
    if (clearDraft) setDraft('');

    try {
      const response = await fetch('/api/patch-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [...messages.slice(-CONTEXT_LIMIT), userMessage] }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      const reply = typeof data?.reply === 'string' ? data.reply.trim().slice(0, REPLY_LIMIT) : '';
      if (!response.ok || !reply) {
        setError(typeof data?.message === 'string' ? data.message || CHAT_ERROR : CHAT_ERROR);
        return;
      }
      setMessages(previous => [
        ...previous.slice(2 - TRANSCRIPT_LIMIT),
        userMessage,
        { role: 'assistant', content: reply },
      ]);
      setPendingQuestion('');
    } catch {
      if (!controller.signal.aborted) setError(CHAT_ERROR);
    } finally {
      if (!controller.signal.aborted) setSending(false);
      if (requestRef.current === controller) requestRef.current = null;
    }
  }

  function submitQuestion(event) {
    event.preventDefault();
    return ask(draft, true);
  }

  function handleComposerKey(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      return ask(draft, true);
    }
  }

  const transcript = pendingQuestion ? [...messages, { role: 'user', content: pendingQuestion }] : messages;

  return (
    <section className="section patch-chat-section" id="ask-chatgpt">
      <div className="page-shell firm-layout">
        <div>
          <p className="eyebrow">QUESTIONS ABOUT PATCH</p>
          <h2>Ask ChatGPT about Patch</h2>
        </div>
        <div className="firm-copy">
          <p>Ask how a Patch Call works, how to get started, or which plan suits you.</p>
          <button type="button" className="text-link patch-chat-trigger" ref={triggerRef} onClick={openChat}
            aria-haspopup="dialog" aria-controls={dialogId}>
            Start a chat with ChatGPT <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>

      <dialog className="patch-chat-dialog" id={dialogId} ref={dialogRef} aria-labelledby={headingId}
        onClose={finishClosing} onKeyDown={containDialogFocus}>
        <div className="patch-chat-panel">
          <header className="patch-chat-header">
            <h2 id={headingId}>Ask ChatGPT about Patch</h2>
            <button type="button" className="patch-chat-close" aria-label="Close chat" ref={closeRef}
              onClick={() => dialogRef.current?.close()}>
              <span aria-hidden="true">×</span>
            </button>
          </header>

          <div className="patch-chat-transcript" role="log" aria-label="Conversation" tabIndex={0} ref={transcriptRef}>
            {transcript.length === 0 && (
              <ul className="patch-chat-starters" aria-label="Suggested questions">
                {STARTERS.map(question => (
                  <li key={question}>
                    <button type="button" onClick={() => {
                      transcriptRef.current?.focus({ preventScroll: true });
                      return ask(question, false);
                    }}>
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {transcript.map(({ role, content }, index) => (
              <div className={`patch-chat-message patch-chat-message--${role}`} key={index}>
                <strong>{role === 'user' ? 'You' : 'ChatGPT'}</strong>
                <p>{role === 'user' ? content : displayReply(content)}</p>
              </div>
            ))}
          </div>

          <form className="patch-chat-composer" onSubmit={submitQuestion}>
            {sending && <p className="patch-chat-status" role="status">ChatGPT is thinking…</p>}
            {error && (
              <div className="patch-chat-status patch-chat-status--error">
                <p role="alert">{error}</p>
                <button type="button" onClick={() => {
                  transcriptRef.current?.focus({ preventScroll: true });
                  return ask(pendingQuestion, false);
                }}>Try again</button>
              </div>
            )}
            <div className="patch-chat-field">
              <label className="patch-chat-label" htmlFor={questionId}>Ask a question about Patch</label>
              <textarea id={questionId} rows={2} value={draft} maxLength={QUESTION_LIMIT} placeholder="Ask about Patch…"
                onChange={event => setDraft(event.target.value)} onKeyDown={handleComposerKey} aria-describedby={noteId} />
              <button type="submit" className="patch-chat-send" disabled={sending || !draft.trim()}>Send</button>
            </div>
            <p className="patch-chat-note" id={noteId}>
              Messages are sent to OpenAI. Keep personal, account or confidential details out of the chat.
            </p>
          </form>
        </div>
      </dialog>
    </section>
  );
}
