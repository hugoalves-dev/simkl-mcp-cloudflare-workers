import { statsResult } from '../contract';

// Keep the wire format compatible with older servers. Only mutually exclusive
// status buckets contribute to counts. Planned runtime is never watch time.
export function dashboard(raw: unknown, locale?: string) {
  const { metrics } = statsResult.parse(raw);
  const values = new Map(metrics.map((m) => [m.label.replace(/^shows /, 'tv '), m.value]));
  const read = (path: string) => {
    const n = values.get(path);
    return typeof n === 'number' && n >= 0 ? n : undefined;
  };
  const sum = (numbers: (number | undefined)[]) =>
    numbers.reduce<number | undefined>((s, v) => (v === undefined ? s : (s ?? 0) + v), undefined);
  const groups = ['anime', 'tv', 'movies'].map((key) => {
    const statuses = ['watching', 'completed', 'plantowatch', 'hold', 'dropped'].map((status) => {
      const path = key + ' / ' + status;
      return {
        status,
        count: read(path + ' / count') ?? read(path),
        episodes: read(path + ' / watched episodes count'),
      };
    });
    return { key, statuses, minutes: read(key + ' / total mins') ?? read(key + ' / watched minutes') };
  });
  const pt = locale?.startsWith('pt');
  const number = new Intl.NumberFormat(locale);
  const duration = (minutes?: number) => {
    if (minutes === undefined) return '—';
    const parts = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
    return parts
      .map((v, i) =>
        v || (!minutes && i === 2)
          ? new Intl.NumberFormat(locale, {
              style: 'unit',
              unit: ['day', 'hour', 'minute'][i],
              unitDisplay: 'short',
            }).format(v)
          : '',
      )
      .filter(Boolean)
      .join(' ');
  };
  const format = (n?: number) => (n === undefined ? '—' : number.format(n));
  const counts = groups.flatMap((g) => g.statuses);
  return {
    metrics,
    groups,
    duration,
    format,
    overview: [
      [pt ? 'Tempo assistido' : 'Watch time', duration(read('total mins') ?? sum(groups.map((g) => g.minutes)))],
      [
        pt ? 'Títulos concluídos' : 'Completed titles',
        format(sum(counts.filter((c) => c.status === 'completed').map((c) => c.count))),
      ],
      [pt ? 'Episódios vistos' : 'Episodes watched', format(sum(counts.map((c) => c.episodes)))],
      [pt ? 'Última semana' : 'Last week', duration(read('watched last week / total mins'))],
    ],
  };
}
