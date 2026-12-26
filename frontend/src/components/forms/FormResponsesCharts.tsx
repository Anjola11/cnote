import { useState, useMemo } from 'react';
import { formatDistanceToNow } from 'date-fns';
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import type { LightboxImageItem } from './ImageLightbox';
import type { ResponseSummaryField } from '../../types/forms';

interface FormResponsesChartsProps {
  summary: ResponseSummaryField[];
  totalResponses: number;
  latestSubmittedAt?: string | null;
  isLoading?: boolean;
  onViewTable: () => void;
  onOpenImage?: (images: LightboxImageItem[], index: number) => void;
}

const CHART_PALETTE = [
  '#4C3A94',
  '#7C69C4',
  '#A89BE0',
  '#3E7B67',
  '#C4843D',
  '#B85A6C',
  '#5B7FA6',
  '#7F7D75',
];

const FIELD_TYPE_LABELS: Record<string, string> = {
  short_answer: 'Short answer',
  long_answer: 'Long answer',
  multiple_choice_single: 'Single choice',
  multiple_choice_multi: 'Multiple choice',
  email: 'Email',
  phone: 'Phone',
  date: 'Date',
  image_upload: 'Image upload',
};

export default function FormResponsesCharts({
  summary,
  totalResponses,
  latestSubmittedAt,
  isLoading = false,
  onViewTable,
  onOpenImage,
}: FormResponsesChartsProps) {
  const [chartModes, setChartModes] = useState<Record<string, 'bar' | 'donut'>>({});

  const stats = useMemo(() => {
    const effectiveTotal =
      totalResponses > 0
        ? totalResponses
        : Math.max(0, ...summary.map(f => f.total_responses ?? 0));

    if (summary.length === 0 || effectiveTotal === 0) {
      return { effectiveTotal, avgCompletion: 0 };
    }

    const totalPct = summary.reduce((sum, field) => {
      const answered = field.answered_count ?? field.text_count ?? 0;
      return sum + Math.min(100, (answered / effectiveTotal) * 100);
    }, 0);

    return {
      effectiveTotal,
      avgCompletion: Math.round(totalPct / summary.length),
    };
  }, [summary, totalResponses]);

  if (isLoading) {
    return (
      <div className="responses-loading">
        <i className="fa-solid fa-spinner fa-spin" /> Loading summary…
      </div>
    );
  }

  if (summary.length === 0 || stats.effectiveTotal === 0) {
    return (
      <div className="responses-empty">
        <i className="fa-solid fa-chart-column responses-empty__icon" />
        <h2>No analytics yet</h2>
        <p>Once people submit responses, summaries and charts will appear here.</p>
      </div>
    );
  }

  const latestLabel = (() => {
    if (!latestSubmittedAt) return '—';
    try {
      return formatDistanceToNow(new Date(latestSubmittedAt), { addSuffix: true });
    } catch {
      return '—';
    }
  })();

  return (
    <div className="responses-charts-wrap">
      {/* KPI strip */}
      <div className="responses-kpi-grid">
        <div className="responses-kpi-card">
          <span className="responses-kpi-card__label">Total responses</span>
          <strong className="responses-kpi-card__value">{stats.effectiveTotal}</strong>
        </div>
        <div className="responses-kpi-card">
          <span className="responses-kpi-card__label">Avg. completion</span>
          <strong className="responses-kpi-card__value">{stats.avgCompletion}%</strong>
        </div>
        <div className="responses-kpi-card">
          <span className="responses-kpi-card__label">Questions</span>
          <strong className="responses-kpi-card__value">{summary.length}</strong>
        </div>
        <div className="responses-kpi-card">
          <span className="responses-kpi-card__label">Latest submission</span>
          <strong className="responses-kpi-card__value responses-kpi-card__value--sm">
            {latestLabel}
          </strong>
        </div>
      </div>

      {/* Field breakdown grid */}
      <div className="responses-charts">
        {summary.map((field) => {
          const fieldTotal = field.total_responses ?? stats.effectiveTotal;
          const answered = field.answered_count ?? field.text_count ?? 0;
          const completionPct = fieldTotal > 0 ? Math.min(100, Math.round((answered / fieldTotal) * 100)) : 0;
          const isSingleChoice = field.type === 'multiple_choice_single';
          const mode = chartModes[field.field_id] || 'bar';

          const tallyEntries = field.tally
            ? Object.entries(field.tally)
            : [];
          const totalVotes = tallyEntries.reduce((s, [, c]) => s + c, 0);
          const denom = isSingleChoice ? Math.max(answered, totalVotes, 1) : Math.max(answered, 1);

          return (
            <div key={field.field_id} className="responses-chart-card">
              <div className="responses-chart-card__header">
                <div className="responses-chart-card__title-wrap">
                  <h3 className="responses-chart-card__label">{field.label || 'Untitled'}</h3>
                  <div className="responses-chart-card__meta">
                    <span className="responses-chart-card__type">
                      {FIELD_TYPE_LABELS[field.type] || field.type}
                    </span>
                    <span className="responses-chart-card__completion">
                      {answered} of {fieldTotal} answered ({completionPct}%)
                    </span>
                  </div>
                </div>

                {field.tally && isSingleChoice && totalVotes > 0 && (
                  <div className="responses-chart-toggle" role="group" aria-label="Chart display mode">
                    <button
                      type="button"
                      className={`responses-chart-toggle__btn ${mode === 'bar' ? 'responses-chart-toggle__btn--active' : ''}`}
                      onClick={() => setChartModes(prev => ({ ...prev, [field.field_id]: 'bar' }))}
                      aria-pressed={mode === 'bar'}
                    >
                      Bars
                    </button>
                    <button
                      type="button"
                      className={`responses-chart-toggle__btn ${mode === 'donut' ? 'responses-chart-toggle__btn--active' : ''}`}
                      onClick={() => setChartModes(prev => ({ ...prev, [field.field_id]: 'donut' }))}
                      aria-pressed={mode === 'donut'}
                    >
                      Donut
                    </button>
                  </div>
                )}
              </div>

              {field.tally ? (
                totalVotes === 0 ? (
                  <p className="responses-chart-card__empty">No answers yet for this question.</p>
                ) : mode === 'donut' && isSingleChoice ? (
                  <div className="responses-donut-wrap">
                    <div className="responses-donut-chart">
                      <ResponsiveContainer width="100%" height={190}>
                        <PieChart>
                          <Pie
                            data={tallyEntries
                              .filter(([, count]) => count > 0)
                              .map(([name, value]) => ({ name, value }))}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={48}
                            outerRadius={76}
                            paddingAngle={2}
                          >
                            {tallyEntries
                              .filter(([, count]) => count > 0)
                              .map(([name], idx) => (
                                <Cell
                                  key={`${name}-${idx}`}
                                  fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                                />
                              ))}
                          </Pie>
                          <Tooltip
                            contentStyle={{
                              background: 'var(--bg-card)',
                              border: '1px solid var(--border)',
                              borderRadius: 8,
                              color: 'var(--text-primary)',
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <ul className="responses-donut-legend">
                      {tallyEntries.map(([name, count], idx) => {
                        const pct = Math.round((count / denom) * 100);
                        const colorIdx = tallyEntries
                          .slice(0, idx)
                          .filter(([, c]) => c > 0).length;
                        const swatchColor =
                          count > 0
                            ? CHART_PALETTE[colorIdx % CHART_PALETTE.length]
                            : 'var(--border)';
                        return (
                          <li key={`${name}-${idx}`} className="responses-donut-legend__item">
                            <span
                              className="responses-donut-legend__dot"
                              style={{ backgroundColor: swatchColor }}
                            />
                            <span className="responses-donut-legend__name">{name}</span>
                            <span className="responses-donut-legend__val">
                              {count} ({pct}%)
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : (
                  <div className="responses-hbar-list">
                    {tallyEntries.map(([name, count], idx) => {
                      const pct = Math.round((count / denom) * 100);
                      return (
                        <div key={`${name}-${idx}`} className="responses-hbar">
                          <div className="responses-hbar__row">
                            <span className="responses-hbar__label">{name}</span>
                            <span className="responses-hbar__count">
                              {count} · {pct}%
                            </span>
                          </div>
                          <div className="responses-hbar__track">
                            <div
                              className="responses-hbar__fill"
                              style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="responses-text-summary">
                  <div className="responses-hbar__track">
                    <div
                      className="responses-hbar__fill"
                      style={{ width: `${completionPct}%` }}
                    />
                  </div>
                  <div className="responses-text-summary__footer">
                    <span className="responses-chart-card__text-note">
                      {field.type === 'image_upload'
                        ? `${field.total_images ?? 0} image${(field.total_images ?? 0) === 1 ? '' : 's'} uploaded across ${answered} response${answered === 1 ? '' : 's'}`
                        : `${answered} response${answered !== 1 ? 's' : ''} collected`}
                    </span>
                    <button
                      type="button"
                      className="responses-text-summary__link"
                      onClick={onViewTable}
                    >
                      Inspect in Table <i className="fa-solid fa-arrow-right" />
                    </button>
                  </div>
                  {field.type === 'image_upload' && field.sample_images && field.sample_images.length > 0 && (
                    <div className="responses-img-gallery">
                      {field.sample_images.map((img, idx) => (
                        <button
                          key={`${img.url}-${idx}`}
                          type="button"
                          className="responses-img-gallery__item"
                          onClick={() => onOpenImage?.(field.sample_images!, idx)}
                          title={img.filename}
                        >
                          <img src={img.thumbnail_url || img.url} alt={img.filename} loading="lazy" decoding="async" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
