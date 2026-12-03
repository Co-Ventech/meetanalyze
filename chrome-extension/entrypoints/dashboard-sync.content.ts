import { AUTH_KEY, DASHBOARD_URL, type AuthSession } from './common/api';

/**
 * Mirrors the dashboard's signed-in account into the extension, so signing in on the dashboard
 * signs the extension in (and signing out there signs it out). The dashboard is the only place
 * credentials are entered.
 */
const DASHBOARD_SESSION_KEY = 'meetanalyze.session';

export default defineContentScript({
  // Static match patterns; the exact dashboard origin is checked at runtime below.
  matches: ['http://localhost:5173/*', 'https://*.vercel.app/*'],
  main() {
    if (location.origin !== new URL(DASHBOARD_URL).origin) return;

    const toSession = (raw: any): AuthSession | null =>
      raw?.token && raw?.user ? { token: raw.token, user: raw.user } : null;

    const sync = (session: AuthSession | null) => {
      if (session) browser.storage.local.set({ [AUTH_KEY]: session });
      else browser.storage.local.remove(AUTH_KEY);
    };

    const readStored = (): AuthSession | null => {
      try {
        const raw = localStorage.getItem(DASHBOARD_SESSION_KEY);
        return raw ? toSession(JSON.parse(raw)) : null;
      } catch {
        return null;
      }
    };

    // Whatever the dashboard shows right now.
    sync(readStored());

    // Sign-in / sign-out in this tab (the dashboard posts a message when it changes its session).
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      if (event.data?.source !== 'meetanalyze-dashboard' || event.data?.type !== 'SESSION') return;
      sync(toSession(event.data.session));
    });

    // Changes made in another dashboard tab.
    window.addEventListener('storage', (event) => {
      if (event.key === DASHBOARD_SESSION_KEY) sync(readStored());
    });
  },
});
