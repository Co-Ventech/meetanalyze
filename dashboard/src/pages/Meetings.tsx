import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { listMeetings, type MeetingSummary } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, formatDuration } from '../lib/format';
import { ErrorBox, Layout, SentimentBadge, Spinner, StatTile, Button } from '../components/ui';

export function MeetingsPage() {
  const { withToken } = useAuth();
  const [meetings, setMeetings] = useState<MeetingSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    withToken(listMeetings).then(setMeetings).catch((e) => setError(e.message));
  };
  useEffect(load, [withToken]);

  const stats = useMemo(() => {
    if (!meetings) return null;
    const analysed = meetings.filter((m) => m.actionItemCount !== null);
    const actions = analysed.reduce((a, m) => a + (m.actionItemCount ?? 0), 0);
    const positive = meetings.filter((m) => m.sentiment === 'positive').length;
    const totalMs = meetings.reduce((a, m) => a + (m.durationMs || 0), 0);
    return { count: meetings.length, analysed: analysed.length, actions, positive, totalMs };
  }, [meetings]);

  return (
    <Layout>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-ink">Your meetings</h1>
        <p className="text-sm text-ink-3 mt-1">How each call went and who has to do what next.</p>
      </div>

      {error && <ErrorBox message={error} action={<Button variant="ghost" onClick={load}>Retry</Button>} />}
      {!meetings && !error && <Spinner label="Loading meetings…" />}

      {meetings && stats && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatTile label="Meetings" value={stats.count} />
            <StatTile label="Action items" value={stats.analysed ? stats.actions : '—'} hint={stats.analysed ? 'across analysed meetings' : undefined} />
            <StatTile
              label="Went well"
              value={stats.analysed ? `${stats.positive}/${stats.analysed}` : '—'}
              hint={stats.analysed ? 'meetings rated positive' : undefined}
            />
            <StatTile label="Time in meetings" value={formatDuration(stats.totalMs)} />
          </div>

          <section className="card overflow-hidden">
            <div className="px-5 py-4 border-b border-line">
              <h2 className="text-base font-semibold text-ink">All meetings</h2>
            </div>
            {meetings.length === 0 ? (
              <div className="px-5 py-12 text-center text-sm text-ink-3">
                No meetings yet. Sign in to the MeetAnalyze extension and join a Google Meet call. The transcript is captured
                automatically and the report appears here when the call ends.
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {meetings.map((m) => (
                  <li key={m.id}>
                    <Link
                      to={`/meetings/${m.id}`}
                      className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 px-5 py-4 hover:bg-surface-2 transition"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-ink truncate">{m.title}</div>
                        <div className="text-xs text-ink-3 mt-0.5 truncate">
                          {formatDateTime(m.startedAt)} · {formatDuration(m.durationMs)}
                          {m.participants.length > 0 && ` · ${m.participants.length} participants`}
                        </div>
                        {m.verdict && <div className="text-sm text-ink-2 mt-1 line-clamp-1">{m.verdict}</div>}
                      </div>
                      <div className="flex items-center gap-4 shrink-0">
                        {m.status === 'ready' && m.actionItemCount !== null ? (
                          <>
                            <SentimentBadge sentiment={m.sentiment} size="sm" />
                            <span className="w-20 text-right text-xs text-ink-3">
                              <span className="text-lg font-semibold tabular text-ink">{m.actionItemCount}</span> actions
                            </span>
                          </>
                        ) : (
                          <span className="text-xs text-ink-3">
                            {m.status === 'failed' ? '⚠ Analysis failed' : m.status === 'processing' ? 'Analysing…' : 'Old format: re-run'}
                          </span>
                        )}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Layout>
  );
}
