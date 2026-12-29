import {
  ruleRunCardCount,
  ruleRunChangeCount,
  type RuleRun,
} from '../../../../core/domain/rules';
import { Icon } from '../../../../ui/icons';
import { formatDateTimeBR } from '../../../../ui/utils';

export function RuleRunsHistory({
  runs,
  onRequestUndo,
}: {
  runs: RuleRun[];
  onRequestUndo: (run: RuleRun) => void;
}) {
  const latest = runs[0];
  if (!latest) return null;

  return (
    <div className="sfo-runs-history">
      <div className="sfo-rules-undo">
        <span className="sfo-rules-undo__text">
          <Icon name="clock" size={13} />
          Última execução {latest.source === 'auto' ? 'automática' : 'manual'}:{' '}
          <strong>{latest.ruleName}</strong> em {ruleRunCardCount(latest)} cartão(ões) ·{' '}
          {formatDateTimeBR(latest.at)}
        </span>
        <button type="button" className="sfo-btn sfo-btn--sm" onClick={() => onRequestUndo(latest)}>
          <Icon name="refresh" size={13} />
          Desfazer
        </button>
      </div>

      {runs.length > 1 && (
        <details className="sfo-runs-more">
          <summary>Histórico reversível ({runs.length} execuções)</summary>
          <ul className="sfo-runs-list">
            {runs.slice(1).map((run) => (
              <li key={run.id}>
                <span className="sfo-runs-list__time">{formatDateTimeBR(run.at)}</span>
                <strong>{run.ruleName}</strong>
                <span className="sfo-rule-log__source">
                  {run.source === 'auto' ? 'automática' : 'manual'}
                </span>
                <span className="sfo-hint">
                  {ruleRunChangeCount(run)} alt. · {ruleRunCardCount(run)} cartão(ões)
                </span>
                <button
                  type="button"
                  className="sfo-btn sfo-btn--sm"
                  onClick={() => onRequestUndo(run)}
                >
                  Desfazer
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
