import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { App as NativeApp } from '@capacitor/app';
import { HapticError, parseLink } from './engine';
import type { Message } from './engine';
import { isNativeApp } from './platform/haptics';
import { ComposeScreen } from './ui/ComposeScreen';
import { FeelScreen } from './ui/FeelScreen';
import { LabScreen } from './ui/LabScreen';
import { LearnScreen } from './ui/LearnScreen';
import { LinkScreen } from './ui/LinkScreen';
import { ReplyScreen } from './ui/ReplyScreen';
import { WalkScreen } from './ui/WalkScreen';
import { AppProvider, useApp } from './ui/state';

type Tab = 'feel' | 'walk' | 'learn' | 'link' | 'more' | 'compose' | 'reply' | 'lab';
type NavId = 'feel' | 'walk' | 'learn' | 'link' | 'more';

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const NAV: { id: NavId; label: string; icon: ReactElement }[] = [
  {
    id: 'feel',
    label: 'Feel',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3.6" fill="currentColor" />
        <path d="M6.5 7.5a7.5 7.5 0 0 0 0 9M17.5 7.5a7.5 7.5 0 0 1 0 9" {...stroke} />
        <path d="M3.5 4.8a11.5 11.5 0 0 0 0 14.4M20.5 4.8a11.5 11.5 0 0 1 0 14.4" {...stroke} opacity="0.55" />
      </svg>
    ),
  },
  {
    id: 'walk',
    label: 'Walk',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3.5l6.5 16.5-6.5-3.8-6.5 3.8z" {...stroke} />
      </svg>
    ),
  },
  {
    id: 'learn',
    label: 'Learn',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="9.5" width="10" height="5" rx="2.5" fill="currentColor" />
        <circle cx="16.8" cy="12" r="2.5" fill="currentColor" />
        <circle cx="21" cy="12" r="1.6" fill="currentColor" opacity="0.6" />
      </svg>
    ),
  },
  {
    id: 'link',
    label: 'Link',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2.5" y="5" width="6.5" height="13" rx="2" {...stroke} />
        <rect x="15" y="5" width="6.5" height="13" rx="2" {...stroke} />
        <path d="M11 10.5v3M13 9v6" {...stroke} />
        <path d="M2 21h20" {...stroke} opacity="0.5" />
      </svg>
    ),
  },
  {
    id: 'more',
    label: 'More',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="5.5" cy="12" r="1.9" fill="currentColor" />
        <circle cx="12" cy="12" r="1.9" fill="currentColor" />
        <circle cx="18.5" cy="12" r="1.9" fill="currentColor" />
      </svg>
    ),
  },
];

const MORE: { id: 'compose' | 'reply' | 'lab'; title: string; text: string; icon: ReactElement }[] = [
  {
    id: 'compose',
    title: 'Compose',
    text: 'Build any message, feel it, and send it as a link or QR code.',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M8 5H5v14h3M16 5h3v14h-3" {...stroke} />
        <circle cx="12" cy="12" r="1.8" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: 'reply',
    title: 'Reply',
    text: 'Answer by tapping a rhythm on the screen. No need to look.',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="15" r="3.2" fill="currentColor" />
        <path d="M7 10a7 7 0 0 1 10 0" {...stroke} />
        <path d="M4 7a11 11 0 0 1 16 0" {...stroke} opacity="0.55" />
      </svg>
    ),
  },
  {
    id: 'lab',
    title: 'Lab',
    text: 'Run the blind test, see accuracy, and check this phone\'s motor.',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9" {...stroke} />
      </svg>
    ),
  },
];

function navOf(tab: Tab): NavId {
  return tab === 'compose' || tab === 'reply' || tab === 'lab' ? 'more' : tab;
}

function MoreScreen({ open }: { open: (tab: 'compose' | 'reply' | 'lab') => void }) {
  return (
    <div className="screen">
      <header className="screen-head">
        <h1>More</h1>
        <p>Tools for building messages, answering by touch and measuring how well people read them.</p>
      </header>
      <ul className="more-list">
        {MORE.map((m) => (
          <li key={m.id}>
            <button type="button" className="more-item" onClick={() => open(m.id)}>
              <span className="more-icon">{m.icon}</span>
              <span>
                <strong>{m.title}</strong>
                <span>{m.text}</span>
              </span>
              <i className="more-chevron" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BackToMore({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="back" onClick={onBack}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      More
    </button>
  );
}

function Shell() {
  const app = useApp();
  const [tab, setTab] = useState<Tab>('feel');
  const [incoming, setIncoming] = useState<Message | null>(null);

  // Link reads the accelerometer itself and the Lab study needs a fixed setup,
  // so environment detection pauses there.
  const { setSensingPaused } = app;
  useEffect(() => setSensingPaused(tab === 'link' || tab === 'lab'), [tab, setSensingPaused]);

  function go(next: Tab) {
    app.stop();
    setTab(next);
    window.scrollTo(0, 0);
  }

  // Android Back (also the TalkBack back gesture): stop a playing pattern
  // first, then step back one level: sub-screen to More, tab to Feel, Feel to
  // the home screen.
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const playingRef = useRef(false);
  playingRef.current = app.playback !== null;
  useEffect(() => {
    if (!isNativeApp()) return;
    let remove: (() => void) | undefined;
    let alive = true;
    void NativeApp.addListener('backButton', () => {
      const now = tabRef.current;
      if (playingRef.current) app.stop();
      else if (now === 'compose' || now === 'reply' || now === 'lab') go('more');
      else if (now !== 'feel') go('feel');
      else void NativeApp.minimizeApp();
    }).then((handle) => {
      if (alive) remove = () => void handle.remove();
      else void handle.remove();
    });
    return () => {
      alive = false;
      remove?.();
    };
    // go and app.stop only read refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Messages can arrive three ways: the page URL (web playground), the URL the
  // Android app was launched with, or a link opened while the app is running.
  useEffect(() => {
    function receive(url: string, required: boolean) {
      if (!/[?&#]m=/.test(url)) {
        if (required) app.showToast('That link has no message in it.');
        return;
      }
      try {
        setIncoming(parseLink(url));
        setTab('feel');
      } catch (error) {
        app.showToast(error instanceof HapticError ? `Link not understood: ${error.message}` : 'Link not understood.');
      }
    }

    receive(window.location.href, false);
    if (!isNativeApp()) return;

    let remove: (() => void) | undefined;
    void NativeApp.getLaunchUrl().then((launch) => {
      if (launch?.url) receive(launch.url, true);
    });
    void NativeApp.addListener('appUrlOpen', (event) => receive(event.url, true)).then((handle) => {
      remove = () => void handle.remove();
    });
    return () => remove?.();
    // Runs once: showToast is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" aria-label="Sparsh">
          <span className="brand-mark" aria-hidden="true">
            <i className="mini-long" />
            <i className="mini-short" />
            <i className="mini-short" />
          </span>
          <span className="brand-name">Sparsh</span>
        </div>
        <span className={`badge${app.device.hasVibrator ? ' badge-on' : ''}`} title={app.device.label}>
          {app.device.hasVibrator ? (app.device.hasAmplitudeControl ? 'Motor + strength' : 'Motor ready') : 'Screen only'}
        </span>
      </header>

      <main id="main">
        {tab === 'feel' && <FeelScreen incoming={incoming} onIncomingDone={() => setIncoming(null)} />}
        {tab === 'walk' && <WalkScreen />}
        {tab === 'learn' && <LearnScreen />}
        {tab === 'link' && <LinkScreen />}
        {tab === 'more' && <MoreScreen open={go} />}
        {(tab === 'compose' || tab === 'reply' || tab === 'lab') && <BackToMore onBack={() => go('more')} />}
        {tab === 'compose' && <ComposeScreen />}
        {tab === 'reply' && <ReplyScreen />}
        {tab === 'lab' && <LabScreen />}
      </main>

      {app.toast && (
        <div className="toast" role="status" aria-live="polite">
          {app.toast}
        </div>
      )}

      <nav className="tabs" aria-label="Sections">
        {NAV.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tab${navOf(tab) === t.id ? ' tab-on' : ''}`}
            aria-current={navOf(tab) === t.id ? 'page' : undefined}
            onClick={() => go(t.id)}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
