import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { SpeakerStat } from '../lib/api';
import { formatTalk, SERIES } from '../lib/format';

/* ---------- shared tooltip ---------- */

function useTooltip() {
  const ref = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const show = (e: React.MouseEvent | React.FocusEvent, content: ReactNode) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const target = (e.target as Element).getBoundingClientRect();
    const x = 'clientX' in e ? e.clientX - box.left : target.left + target.width / 2 - box.left;
    const y = 'clientY' in e ? e.clientY - box.top : target.top - box.top;
    setTip({ x, y, content });
  };
  const hide = () => setTip(null);
  const node = tip && (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 max-w-[280px] rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink shadow-lg"
      style={{
        left: Math.min(Math.max(tip.x, 8), (ref.current?.clientWidth ?? 0) - 8),
        top: tip.y - 12,
        transform: `translate(${tip.x > (ref.current?.clientWidth ?? 0) / 2 ? '-100%' : '0'}, -100%)`,
      }}
    >
      {tip.content}
    </div>
  );
  return { ref, show, hide, node };
}

/* ---------- talk time: one segmented bar + legend ---------- */

export function TalkTime({ stats }: { stats: SpeakerStat[] }) {
  const { ref, show, hide, node } = useTooltip();
  // Fixed colour per speaker in talk-time order; anything past 7 folds into "Other"
  const segments = useMemo(() => {
    const top = stats.slice(0, 7);
    const rest = stats.slice(7);
    const rows = top.map((s, i) => ({ ...s, color: SERIES[i]! }));
    if (rest.length) {
      rows.push({
        speaker: `Other (${rest.length})`,
        isSelf: false,
        turns: rest.reduce((a, s) => a + s.turns, 0),
        words: rest.reduce((a, s) => a + s.words, 0),
        talkMs: rest.reduce((a, s) => a + s.talkMs, 0),
        talkShare: Math.round(rest.reduce((a, s) => a + s.talkShare, 0) * 10) / 10,
        color: 'var(--text-muted)',
      });
    }
    return rows;
  }, [stats]);

  if (!segments.length) return <p className="text-sm text-ink-3">No speech was captured.</p>;

  return (
    <div ref={ref} className="relative flex flex-col gap-4">
      <div className="flex h-4 w-full gap-[2px] rounded-full overflow-hidden" role="img" aria-label="Share of talk time per speaker">
        {segments.map((s) => {
          const content = (
            <>
              <div className="font-semibold">{s.speaker}{s.isSelf ? ' (you)' : ''}</div>
              <div className="text-ink-2 tabular">
                {s.talkShare}% · {formatTalk(s.talkMs)} · {s.turns} turns · {s.words} words
              </div>
            </>
          );
          return (
            <div
              key={s.speaker}
              tabIndex={0}
              className="h-full min-w-[3px] outline-offset-2"
              style={{ flexGrow: Math.max(s.talkShare, 0.5), flexBasis: 0, background: s.color }}
              onMouseMove={(e) => show(e, content)}
              onMouseLeave={hide}
              onFocus={(e) => show(e, content)}
              onBlur={hide}
            />
          );
        })}
      </div>
      <ul className="flex flex-col gap-2">
        {segments.map((s) => (
          <li key={s.speaker} className="flex items-center gap-2 text-sm min-w-0">
            <span aria-hidden className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: s.color }} />
            <span className="text-ink truncate">
              {s.speaker}
              {s.isSelf && <span className="text-ink-3"> (you)</span>}
            </span>
            <span className="ml-auto tabular text-ink-2 shrink-0">
              {s.talkShare}% <span className="text-ink-3">· {formatTalk(s.talkMs)}</span>
            </span>
          </li>
        ))}
      </ul>
      {node}
    </div>
  );
}
