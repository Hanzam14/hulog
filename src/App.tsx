import {
  t,
  useLanguage,
  label,
  languageSnapshot,
  type Key,
  type Lang,
} from "./i18n";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { load, rpc, supabase } from "./data";
import type { Snapshot } from "./data";
import { isNavigatorOffline } from "./helpers";
import { flushOutbox, isQueuedResult } from "./outbox";
import type { Run } from "./components/shared";
import { ActiveInvite, WelcomeActions } from "./components/InviteEntry";
import Home from "./screens/Home";
import { getSoloSession, isSoloMode, setSoloMode } from "./solo";
import Tally from "./components/Tally";
import { UpdateBanner } from "./components/AppUpdates";
import { InstallBanner } from "./components/InstallSettings";
import { celebratePayout, recentlyReceived } from "./components/confetti";
import { closed } from "./components/shared";
import {
  IconBell,
  IconCalendar,
  IconHome,
  IconReceipt2,
  IconUsers,
} from "@tabler/icons-react";

const Join = lazy(() => import("./screens/Join"));
const NoGroup = lazy(() => import("./screens/NoGroup"));
const Waiting = lazy(() => import("./screens/Waiting"));
const Propose = lazy(() => import("./screens/Propose"));
const Detail = lazy(() => import("./screens/Detail"));
const History = lazy(() => import("./screens/History"));
const Recap = lazy(() => import("./screens/Recap"));
const Wishlist = lazy(() => import("./screens/Wishlist"));
const Changes = lazy(() => import("./screens/Changes"));
const Settings = lazy(() => import("./screens/Settings"));
const Record = lazy(() => import("./screens/Record"));
const ProposeIpon = lazy(() => import("./screens/ProposeIpon"));
const IponDetail = lazy(() => import("./screens/IponDetail"));
const RecordIpon = lazy(() => import("./screens/RecordIpon"));
const Tracker = lazy(() => import("./screens/Tracker"));

export default function App() {
  const language = useLanguage();
  const [session, setSession] = useState<Session | null>(() =>
    isSoloMode() ? getSoloSession() : null,
  );
  const languageReadyUser = useRef<string | null>(null);
  const lastLanguageAttempt = useRef<{ userId: string; language: Lang } | null>(
    null,
  );
  const [ready, setReady] = useState(() => isSoloMode() || !supabase);
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(isNavigatorOffline);
  const [success, setSuccess] = useState<{ message: Key } | null>(null);
  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 3000);
    return () => window.clearTimeout(timer);
  }, [success]);
  const location = useLocation();
  const persistLanguage = useCallback((userId: string, value: Lang) => {
    if (
      lastLanguageAttempt.current?.userId === userId &&
      lastLanguageAttempt.current.language === value
    )
      return;
    lastLanguageAttempt.current = { userId, language: value };
    void rpc("set_notification_language", { p_language: value }).catch(() => {
      // Push-language sync must never prevent the local language from applying.
    });
  }, []);
  useEffect(() => {
    if (!session) {
      languageReadyUser.current = null;
      lastLanguageAttempt.current = null;
      return;
    }
    let alive = true;
    languageReadyUser.current = null;
    lastLanguageAttempt.current = null;
    void (async () => {
      let serverLanguage: Lang | null = null;
      try {
        const rawPrefs = await rpc("get_notification_prefs");
        const row = Array.isArray(rawPrefs) ? rawPrefs[0] : rawPrefs;
        if (
          row &&
          (row.language === "en" ||
            row.language === "tl" ||
            row.language === "taglish")
        )
          serverLanguage = row.language;
      } catch {
        // A failed preference read should not affect app language or sign-in.
      }
      if (!alive) return;
      languageReadyUser.current = session.user.id;
      const currentLanguage = languageSnapshot();
      if (serverLanguage === currentLanguage)
        lastLanguageAttempt.current = {
          userId: session.user.id,
          language: currentLanguage,
        };
      else persistLanguage(session.user.id, currentLanguage);
    })();
    return () => {
      alive = false;
    };
  }, [session, persistLanguage]);
  useEffect(() => {
    if (session && languageReadyUser.current === session.user.id)
      persistLanguage(session.user.id, language);
  }, [language, persistLanguage, session]);
  useEffect(() => {
    if (
      !data ||
      !session ||
      !data.memberships.some(
        (m) => m.user_id === session.user.id && m.status === "active",
      )
    )
      return;
    for (const cycle of data.cycles) {
      if (
        closed(cycle) &&
        cycle.payout_state === "Received" &&
        recentlyReceived(cycle.received_at) &&
        cycle.receiver_id !== session.user.id
      ) {
        celebratePayout(cycle.id, data);
      }
    }
  }, [data, session]);
  const refresh = useCallback(async () => {
    if (!isSoloMode() && session?.user.id === "solo-user") {
      setSession(null);
      setData(null);
      return;
    }
    const next = await load();
    setData(next);
  }, [session]);
  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    let authEventSeen = false;
    supabase.auth.getSession().then(({ data: result, error: authError }) => {
      if (alive && !authEventSeen && !isSoloMode()) {
        setSession(result.session);
        setReady(true);
        if (authError) setError(authError.message);
      }
    });
    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, next) => {
        authEventSeen = true;
        if (!isSoloMode()) {
          setSession(next);
          setData(null);
          setReady(true);
        }
      },
    );
    return () => {
      alive = false;
      listener.subscription.unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    let alive = true;
    const reload = () => {
      const local = isSoloMode();
      return load()
        .then((next) => {
          if (alive && local === isSoloMode()) setData(next);
        })
        .catch((e) => {
          // Offline polls are expected to fail; the offline banner says so.
          if (alive && local === isSoloMode() && !isNavigatorOffline())
            setError(String(e.message));
        });
    };
    void reload();
    const timer = window.setInterval(() => {
      void reload();
    }, 30000);
    window.addEventListener("focus", reload);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [session]);
  // Send records saved offline when the app opens, regains focus or comes back
  // online. Each carries its own request key, so a repeat never records twice.
  useEffect(() => {
    const userId = session?.user.id;
    if (!userId || isSoloMode()) return;
    let alive = true;
    const sync = async () => {
      const result = await flushOutbox(userId);
      if (!alive || result.sent === 0) return;
      try {
        await refresh();
        setSuccess({ message: "Your offline records were synced. Salamat!" });
      } catch {
        /* The next poll loads the fresh data. */
      }
    };
    void sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    return () => {
      alive = false;
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
    };
  }, [session, refresh]);
  const run: Run = async (action, options) => {
    setBusy(true);
    setError("");
    setSuccess(null);
    try {
      const result = await action();
      // A record saved on this phone for later has nothing new to load yet.
      const queued = isQueuedResult(result);
      if (queued) {
        // Nothing to refresh; the strip on Home shows it.
      } else if (isSoloMode()) {
        await refresh();
      } else if (supabase && (await supabase.auth.getSession()).data.session) {
        await refresh();
      }
      if (options?.showSuccess !== false)
        setSuccess({
          message: queued
            ? "Saved on this phone. It will sync when you're back online."
            : "Saved. Salamat!",
        });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const signIn = () =>
    run(
      async () => {
        const { error: authError } = await supabase!.auth.signInWithOAuth({
          provider: "google",
          options: {
            redirectTo: `${window.location.origin}${location.pathname}`,
          },
        });
        if (authError) throw authError;
      },
      { showSuccess: false },
    );
  const signOut = () =>
    run(
      async () => {
        if (isSoloMode()) {
          setSoloMode(false);
          setSession(null);
          setData(null);
          return;
        }
        const { error: authError } = await supabase!.auth.signOut();
        if (authError) throw authError;
        setData(null);
      },
      { showSuccess: false },
    );
  if (!supabase && !isSoloMode())
    return (
      <main className="welcome">
        <UpdateBanner />
        <h1>{t("Hulog")}</h1>
        <p>{t("Our pot, one day at a time.")}</p>
        <section>
          <h2>{t("Connect your Supabase project")}</h2>
          <p>
            {t(
              "Copy .env.example to .env and follow SETUP.md, then restart the app.",
            )}
          </p>
        </section>
        <button
          type="button"
          className="big"
          onClick={() => {
            setSoloMode(true);
            setSession(getSoloSession());
            void refresh();
          }}
        >
          {t("Go solo on this device")}
        </button>
      </main>
    );
  const own = data?.memberships.find((m) => m.user_id === session?.user.id);
  const unreadCount = data?.changes.filter((h) => h.unread).length ?? 0;
  return (
    <div className="app">
      <header>
        <Link to="/" className="brand">
          {t("Hulog").toLowerCase()}
          <span className="dot">.</span>
        </Link>
        {session && (
          <div className="header-actions">
            {own && own.status === "active" && (
              <NavLink
                to="/changes"
                className="header-bell"
                aria-label={
                  unreadCount > 0
                    ? t("Unread changes: {count}", { count: unreadCount })
                    : t("Changes")
                }
              >
                <IconBell size={18} stroke={2} aria-hidden="true" />
                {unreadCount > 0 && (
                  <span className="header-bell-count" aria-hidden="true">
                    {unreadCount}
                  </span>
                )}
              </NavLink>
            )}
            {!(own && own.status === "active") && (
              <button className="quiet" disabled={busy} onClick={signOut}>
                {t("Sign out")}
              </button>
            )}
          </div>
        )}
      </header>
      <UpdateBanner />
      <InstallBanner />
      {offline && (
        <div role="status" className="notice offline-banner">
          {session && !isSoloMode()
            ? t(
                "You're offline. Hulog and expense records are saved on this phone and sync later. Other changes need internet.",
              )
            : t("You're offline. Changes won't save until you're back online.")}
        </div>
      )}
      {error && (
        <div role="alert" className="notice error">
          {label(error)}
          <button className="quiet" onClick={() => setError("")}>
            {t("Dismiss")}
          </button>
        </div>
      )}
      {success && (
        <div role="status" className="notice">
          {t(success.message)}
        </div>
      )}
      {!ready ? (
        <main aria-busy="true">
          <p className="sr-only">{t("Loading…")}</p>
          <div className="skeleton-stack" aria-hidden="true">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-card" />
            <div className="skeleton skeleton-row" />
          </div>
        </main>
      ) : !session ? (
        <main className="welcome">
          <h1>
            <span className="welcome-title-lead">{t("Paluwagan para sa")}</span>
            <br />
            {t("ating dalawa")}
            <span className="dot">.</span>
          </h1>
          <p>
            {t(
              "One sticker for every day you hulog. Fill your row, take turns getting the pot. You hold the money; Hulog keeps the record.",
            )}
          </p>
          <figure>
            <div className="row">
              <strong>{t("Angelo")}</strong>
              <span className="meta">9/15</span>
            </div>
            <Tally
              label={t("Angelo")}
              paid={9}
              pending={0}
              total={15}
              tone="pink"
            />
            <div className="row">
              <strong>{t("Vinice")}</strong>
              <span className="meta">7/15</span>
            </div>
            <Tally
              label={t("Vinice")}
              paid={7}
              pending={2}
              total={15}
              tone="blue"
            />
            <figcaption>{t("Example: ₱50 a day for 15 days.")}</figcaption>
          </figure>
          <WelcomeActions
            busy={busy}
            onSignIn={() => void signIn()}
            onSolo={() => {
              setSoloMode(true);
              setSession(getSoloSession());
              void refresh();
            }}
          />
        </main>
      ) : !data ? (
        <main aria-busy="true">
          <p className="sr-only">{t("Loading your group…")}</p>
          <div className="skeleton-stack" aria-hidden="true">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-card" />
            <div className="skeleton skeleton-row" />
            <div className="skeleton skeleton-row" />
          </div>
          <button disabled={busy} onClick={() => run(refresh)}>
            {t("Try again")}
          </button>
        </main>
      ) : own && own.status !== "active" ? (
        <main>
          <Suspense
            fallback={
              <div className="skeleton-stack" aria-hidden="true">
                <div className="skeleton skeleton-title" />
                <div className="skeleton skeleton-card" />
              </div>
            }
          >
            <Waiting
              status={own.status}
              run={run}
              busy={busy}
              user={session.user.id}
              onSignOut={() => void signOut()}
            />
          </Suspense>
        </main>
      ) : !own ? (
        <main>
          <Suspense
            fallback={
              <div className="skeleton-stack" aria-hidden="true">
                <div className="skeleton skeleton-title" />
                <div className="skeleton skeleton-card" />
              </div>
            }
          >
            <Routes>
              <Route
                path="/join/:token"
                element={<Join run={run} busy={busy} />}
              />
              <Route
                path="*"
                element={
                  <NoGroup run={run} busy={busy} user={session.user.id} />
                }
              />
            </Routes>
          </Suspense>
        </main>
      ) : (
        <>
          <nav>
            <NavLink to="/" end>
              <IconHome aria-hidden="true" />
              <span className="nav-label">{t("Home")}</span>
            </NavLink>
            <NavLink to="/tracker">
              <IconReceipt2 aria-hidden="true" />
              <span className="nav-label">{t("Expenses")}</span>
            </NavLink>
            <NavLink to="/history">
              <IconCalendar aria-hidden="true" />
              <span className="nav-label">{t("History")}</span>
            </NavLink>
            <NavLink to="/settings">
              <IconUsers aria-hidden="true" />
              <span className="nav-label">{t("Grupo")}</span>
            </NavLink>
          </nav>
          <main>
            <Suspense
              fallback={
                <div className="skeleton-stack" aria-hidden="true">
                  <div className="skeleton skeleton-title" />
                  <div className="skeleton skeleton-card" />
                  <div className="skeleton skeleton-row" />
                </div>
              }
            >
              <Routes>
              <Route
                path="/"
                element={
                  <Home
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/hulog"
                element={
                  <Record
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/propose"
                element={
                  <Propose
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/cycles/:id"
                element={
                  <Detail
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/ipon/new"
                element={
                  <ProposeIpon
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/ipon/:id"
                element={
                  <IponDetail
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/ipon/:id/record"
                element={
                  <RecordIpon
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/tracker"
                element={
                  <Tracker
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/history"
                element={
                  <History
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/recap"
                element={
                  <Recap
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/wishlist"
                element={
                  <Wishlist
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                  />
                }
              />
              <Route
                path="/changes"
                element={<Changes data={data} run={run} busy={busy} />}
              />
              <Route
                path="/settings"
                element={
                  <Settings
                    data={data}
                    user={session.user.id}
                    run={run}
                    busy={busy}
                    onSignOut={() => void signOut()}
                  />
                }
              />
              <Route
                path="/join/:token"
                element={
                  <ActiveInvite busy={busy} onExitSolo={() => void signOut()} />
                }
              />
              <Route
                path="*"
                element={
                  <p>
                    {t("You already have a group.")}{" "}
                    <Link to="/">{t("Go home")}</Link>
                  </p>
                }
              />
              </Routes>
            </Suspense>
          </main>
        </>
      )}
      {ready &&
        (!session ||
          (data?.groups[0] &&
            own?.status === "active" &&
            location.pathname === "/")) && (
          <footer>{t("Records only. No money moves through Hulog.")}</footer>
        )}
    </div>
  );
}
