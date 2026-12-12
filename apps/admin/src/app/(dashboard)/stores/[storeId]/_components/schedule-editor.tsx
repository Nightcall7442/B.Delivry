'use client';

import { dayLabel, type DayForm } from './schedule';

/** The opening hours, a day per row: a tick opens the day, two clocks say when. */
export function ScheduleEditor({
  week,
  onDayChange,
}: {
  week: readonly DayForm[];
  onDayChange: (weekday: number, patch: Partial<DayForm>) => void;
}) {
  return (
    <fieldset className="mt-3">
      <legend className="eyebrow">Часы работы</legend>
      <div className="mt-1 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {week.map((day) => {
          const label = dayLabel(day.weekday);
          return (
            <div key={day.weekday} className="flex items-center gap-2 text-sm">
              <span className="w-6 font-semibold">{label}</span>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={!day.closed}
                  aria-label={`${label}: работает`}
                  onChange={(e) => onDayChange(day.weekday, { closed: !e.target.checked })}
                />
                {day.closed ? <span className="text-ink-muted">выходной</span> : null}
              </label>
              {day.closed ? null : (
                <>
                  <input
                    className="field w-auto tabular-nums"
                    type="time"
                    lang="ru"
                    aria-label={`${label}: открывается`}
                    value={day.opens}
                    onChange={(e) => onDayChange(day.weekday, { opens: e.target.value })}
                  />
                  <span className="text-ink-muted">—</span>
                  <input
                    className="field w-auto tabular-nums"
                    type="time"
                    lang="ru"
                    aria-label={`${label}: закрывается`}
                    value={day.closes}
                    onChange={(e) => onDayChange(day.weekday, { closes: e.target.value })}
                  />
                </>
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
