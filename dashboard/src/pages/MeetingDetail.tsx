import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  deleteMeeting,
  getMeeting,
  isCurrentInsight,
  retryMeeting,
  type CitedText,
  type MeetingDetail,
  type TranscriptTurn,
} from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, formatDuration } from '../lib/format';
import { Button, ErrorBox, Layout, Section, SentimentBadge, Spinner } from '../components/ui';
import { TalkTime } from '../components/charts';

/** Small link to the transcript lines a statement is based on, labelled with the first line's time. */
function SourceLink({ evidence, turns, onShow }: { evidence: string[]; turns: Map<string, TranscriptTurn>; onShow: (ids: string[]) => void }) {
  const cited = evidence.map((id) => turns.get(id)).filter((t): t is TranscriptTurn => !!t);
  if (!cited.length) return null;
  const label = cited[0]!.timestamp || 'source';
  return (
    <button
      onClick={() => onShow(cited.map((t) => t.id))}
      className="inline-flex items-center gap-1 align-baseline ml-1.5 px-1.5 py-px rounded text-[11px] font-medium tabular text-accent bg-[color-mix(in_oklab,var(--accent)_10%,transparent)] hover:bg-[color-mix(in_oklab,var(--accent)_20%,transparent)] cursor-pointer whitespace-nowrap"
      title={`Show ${cited.length === 1 ? 'the line' : `the ${cited.length} lines`} this is based on`}
    >
      {label}
      {cited.length > 1 && <span className="text-ink-3">+{cited.length - 1}</span>}
    </button>
  );
}

export function MeetingDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { withToken } = useAuth();
  const [meeting, setMeeting] = useState<MeetingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [highlight, setHighlight] = useState<string[]>([]);

  useEffect(() => {
    setError(null);
    withToken((t) => getMeeting(t, id)).then(setMeeting).catch((e) => setError(e.message));
  }, [id, withToken]);

  // Scroll the first highlighted line into view once the transcript has rendered.
  useEffect(() => {
    if (!highlight.length) return;
    document.getElementById(`turn-${highlight[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlight, showTranscript]);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      setMeeting(await withToken((t) => retryMeeting(t, id)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRetrying(false);
    }
  };

  const remove = async () => {
    if (!window.confirm('Delete this meeting and its report? This cannot be undone.')) return;
    try {
      await withToken((t) => deleteMeeting(t, id));
      navigate('/meetings');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const turns = useMemo(() => meeting?.transcript.filter((t) => !t.systemNotice && t.text?.trim()) ?? [], [meeting]);
  const turnsById = useMemo(() => new Map(turns.map((t) => [t.id, t])), [turns]);
  const showSource = (ids: string[]) => {
    setHighlight(ids);
    setShowTranscript(true);
  };

  const insight = isCurrentInsight(meeting?.insight) ? meeting!.insight : null;
  const legacy = meeting?.status === 'ready' && meeting.insight && !insight;
  const cited = (c: CitedText) => (
    <>
      {c.text}
      <SourceLink evidence={c.evidence} turns={turnsById} onShow={showSource} />
    </>
  );

  return (
    <Layout>
      <Link to="/meetings" className="text-sm text-ink-3 hover:text-ink">← All meetings</Link>

      {error && <div className="mt-4"><ErrorBox message={error} /></div>}
      {!meeting && !error && <Spinner label="Loading meeting…" />}

      {meeting && (
        <div className="flex flex-col gap-6 mt-3">
          {/* Header */}
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold text-ink break-words">{meeting.title}</h1>
              <p className="text-sm text-ink-3 mt-1">
                {formatDateTime(meeting.startedAt)} · {formatDuration(meeting.durationMs)}
                {meeting.participants.length > 0 && ` · ${meeting.participants.length} participants`}
                {meeting.meetCode && ` · ${meeting.meetCode}`}
              </p>
            </div>
            <Button variant="ghost" onClick={remove} className="shrink-0 self-start">Delete</Button>
          </div>

          {meeting.status !== 'ready' || !insight ? (
            <ErrorBox
              message={
                meeting.status === 'processing'
                  ? 'This meeting is still being analysed.'
                  : legacy
                  ? 'This meeting was analysed with the old sales-scorecard format. Run it again to get the meeting summary and action items.'
                  : `The analysis did not complete${meeting.error ? `: ${meeting.error.slice(0, 200)}` : '.'}`
              }
              action={<Button onClick={retry} disabled={retrying}>{retrying ? 'Analysing…' : 'Run analysis again'}</Button>}
            />
          ) : (
            <>
              {/* How it went */}
              <section className="card p-5 sm:p-6">
                <div className="flex items-center gap-3 mb-3">
                  <h2 className="text-xs uppercase tracking-wide text-ink-3">How the meeting went</h2>
                  <SentimentBadge sentiment={insight.sentiment} size="sm" />
                </div>
                {insight.verdict && <p className="text-xl font-semibold text-ink leading-snug">{insight.verdict}</p>}
                {insight.summary.length > 0 && (
                  <p className="text-[15px] leading-relaxed text-ink-2 mt-3">
                    {insight.summary.map((s, i) => (
                      <span key={i}>{cited(s)} </span>
                    ))}
                  </p>
                )}
                {insight.nextStep && (
                  <p className="mt-4 pt-4 border-t border-line text-sm text-ink">
                    <span className="font-semibold">Next step: </span>
                    {cited(insight.nextStep)}
                  </p>
                )}
              </section>

              {/* Action items */}
              <Section
                title={`Action items (${insight.actionItems.length})`}
                subtitle="Commitments made during the call. Click a time to see where it was said."
              >
                {insight.actionItems.length === 0 ? (
                  <p className="text-sm text-ink-3">No one committed to a task during this call.</p>
                ) : (
                  <div className="overflow-x-auto -mx-5">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs uppercase tracking-wide text-ink-3 border-b border-line">
                          <th className="font-medium px-5 py-2">Task</th>
                          <th className="font-medium px-3 py-2">Owner</th>
                          <th className="font-medium px-3 py-2">Due</th>
                          <th className="font-medium px-5 py-2 text-right">Said at</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {insight.actionItems.map((a, i) => (
                          <tr key={i} className="align-top">
                            <td className="px-5 py-3 text-ink">{a.task}</td>
                            <td className="px-3 py-3 text-ink whitespace-nowrap font-medium">{a.owner}</td>
                            <td className="px-3 py-3 text-ink-2 whitespace-nowrap">{a.due || <span className="text-ink-3">—</span>}</td>
                            <td className="px-5 py-3 text-right">
                              <SourceLink evidence={a.evidence} turns={turnsById} onShow={showSource} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Section title="Talk time" subtitle="Share of speaking time from the captions.">
                  <TalkTime stats={meeting.speakerStats} />
                </Section>
                <Section title="Participants">
                  {meeting.participants.length ? (
                    <ul className="flex flex-wrap gap-2">
                      {meeting.participants.map((p) => (
                        <li key={p} className="px-2.5 py-1 rounded-full border border-line text-sm text-ink">{p}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-3">No participants were detected.</p>
                  )}
                  {insight.limitations.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-line">
                      <h3 className="text-xs uppercase tracking-wide text-ink-3 mb-1.5">Report limitations</h3>
                      <ul className="list-disc pl-5 flex flex-col gap-1 text-sm text-ink-2 marker:text-ink-3">
                        {insight.limitations.map((l, i) => <li key={i}>{l}</li>)}
                      </ul>
                    </div>
                  )}
                </Section>
              </div>
            </>
          )}

          {/* Transcript */}
          <section className="card">
            <button
              onClick={() => setShowTranscript((v) => !v)}
              className="w-full flex items-center justify-between px-5 py-4 text-left cursor-pointer"
              aria-expanded={showTranscript}
            >
              <span>
                <span className="text-base font-semibold text-ink">Transcript</span>
                <span className="text-sm text-ink-3 ml-2">{turns.length} turns · from Google Meet captions</span>
              </span>
              <span className="text-ink-3">{showTranscript ? '▲' : '▼'}</span>
            </button>
            {showTranscript && (
              <ol className="border-t border-line px-3 py-3 flex flex-col gap-1 max-h-[600px] overflow-y-auto">
                {turns.map((t) => {
                  const on = highlight.includes(t.id);
                  return (
                    <li
                      key={t.id}
                      id={`turn-${t.id}`}
                      className="flex gap-3 text-sm rounded-md px-2 py-1.5 border-l-2 transition-colors"
                      style={{
                        borderColor: on ? 'var(--accent)' : 'transparent',
                        background: on ? 'color-mix(in oklab, var(--accent) 10%, transparent)' : undefined,
                      }}
                    >
                      <span className="w-14 shrink-0 text-xs text-ink-3 tabular pt-0.5">{t.timestamp}</span>
                      <div className="min-w-0">
                        <span className="font-semibold text-ink">{t.speaker}</span>
                        {t.isSelf && <span className="text-ink-3 text-xs"> (you)</span>}
                        <p className="text-ink-2">{t.text}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          {meeting.model && <p className="text-xs text-ink-3">Analysed with {meeting.model}.</p>}
        </div>
      )}
    </Layout>
  );
}
