import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  TrelloBoard,
  TrelloCard,
  TrelloLabel,
  TrelloList,
} from '../../core/domain/types';
import {
  BULK_IMPORT_CONFIRM_THRESHOLD,
  BULK_IMPORT_MAX_BATCH,
  DEFAULT_BULK_IMPORT_FILTER,
  TITLE_TEMPLATE_OPTIONS,
  extractImportFacets,
  filterImportCandidates,
  formatImportedCardDescription,
  formatImportedCardTitle,
  type BulkImportCandidate,
  type BulkImportFilter,
  type TitleTemplate,
} from '../../core/import/bulk-import';
import { callRpc, errorMessage } from '../../core/messaging/client';
import { Icon } from '../icons';
import { showToast } from '../toast';
import { classNames, fromDateInputValue, labelColorHex, labelTextColor } from '../utils';
import { ErrorState, Spinner } from './common';
import { Modal } from './Modal';

export interface BulkImportModalProps {
  source: 'dashboard' | 'sei';
  candidates: BulkImportCandidate[];
  initialBoardId?: string;
  initialListId?: string;
  seiUrl?: string | null;
  onClose: () => void;
  onImported: (created: TrelloCard[]) => void;
}

interface ImportFailure {
  number: string;
  message: string;
}

interface ImportReport {
  created: TrelloCard[];
  failures: ImportFailure[];
  cancelled: number;
}

export function BulkImportModal({
  source,
  candidates,
  initialBoardId,
  initialListId,
  seiUrl,
  onClose,
  onImported,
}: BulkImportModalProps) {
  const hasCheckedInSei = useMemo(
    () => source === 'sei' && candidates.some((item) => item.checkedInSei),
    [source, candidates],
  );

  const [filter, setFilter] = useState<BulkImportFilter>(() => ({
    ...DEFAULT_BULK_IMPORT_FILTER,
    onlyCheckedInSei: hasCheckedInSei,
  }));
  const [selected, setSelected] = useState<Set<string>>(() => {
    if (!hasCheckedInSei) return new Set();
    return new Set(
      candidates
        .filter((item) => item.checkedInSei && item.existingCardCount === 0)
        .slice(0, BULK_IMPORT_MAX_BATCH)
        .map((item) => item.number),
    );
  });

  const [boards, setBoards] = useState<TrelloBoard[]>([]);
  const [boardId, setBoardId] = useState(initialBoardId ?? '');
  const [lists, setLists] = useState<TrelloList[]>([]);
  const [listId, setListId] = useState(initialListId ?? '');
  const [labels, setLabels] = useState<TrelloLabel[]>([]);
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [titleTemplate, setTitleTemplate] = useState<TitleTemplate>('spec_or_type');
  const [due, setDue] = useState('');
  const [includeMetadata, setIncludeMetadata] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(
    null,
  );
  const [report, setReport] = useState<ImportReport | null>(null);
  const cancelRef = useRef(false);
  const defaultListIdRef = useRef(initialListId ?? '');

  useEffect(() => {
    let active = true;
    Promise.all([callRpc('settings:get', undefined), callRpc('trello:boards', { fresh: false })])
      .then(([settings, nextBoards]) => {
        if (!active) return;
        setBoards(nextBoards);
        if (!defaultListIdRef.current) defaultListIdRef.current = settings.defaultListId || '';
        const preferred =
          nextBoards.find((board) => board.id === (initialBoardId || settings.defaultBoardId)) ??
          nextBoards[0];
        if (preferred) setBoardId(preferred.id);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialBoardId]);

  useEffect(() => {
    if (!boardId) {
      setLists([]);
      setListId('');
      setLabels([]);
      return;
    }
    let active = true;
    Promise.all([
      callRpc('trello:lists', { boardId, fresh: false }),
      callRpc('trello:board-labels', { boardId, fresh: false }),
    ])
      .then(([nextLists, nextLabels]) => {
        if (!active) return;
        setLists(nextLists);
        setLabels(nextLabels);
        setSelectedLabelIds((current) =>
          current.filter((id) => nextLabels.some((label) => label.id === id)),
        );
        setListId((current) => {
          if (current && nextLists.some((list) => list.id === current)) return current;
          const preferred = nextLists.find((list) => list.id === defaultListIdRef.current);
          return (preferred ?? nextLists[0])?.id ?? '';
        });
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [boardId]);

  const facets = useMemo(() => extractImportFacets(candidates), [candidates]);
  const visibleCandidates = useMemo(
    () => filterImportCandidates(candidates, filter),
    [candidates, filter],
  );
  const candidateByNumber = useMemo(
    () => new Map(candidates.map((item) => [item.number, item])),
    [candidates],
  );

  const toggleCandidate = (number: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(number)) {
        next.delete(number);
      } else {
        if (next.size >= BULK_IMPORT_MAX_BATCH) {
          showToast(`Limite máximo de ${BULK_IMPORT_MAX_BATCH} processos por lote.`, 'info');
          return previous;
        }
        next.add(number);
      }
      return next;
    });
  };

  const toggleMarker = (markerValue: string) => {
    setFilter((previous) => ({
      ...previous,
      markers: previous.markers.includes(markerValue)
        ? previous.markers.filter((item) => item !== markerValue)
        : [...previous.markers, markerValue],
    }));
  };

  const toggleLabel = (labelId: string) => {
    setSelectedLabelIds((previous) =>
      previous.includes(labelId) ? previous.filter((id) => id !== labelId) : [...previous, labelId],
    );
  };

  const selectFiltered = () => {
    const batch = visibleCandidates.slice(0, BULK_IMPORT_MAX_BATCH).map((item) => item.number);
    setSelected(new Set(batch));
    if (visibleCandidates.length > BULK_IMPORT_MAX_BATCH) {
      showToast(
        `Selecionados os primeiros ${BULK_IMPORT_MAX_BATCH} de ${visibleCandidates.length} processos (limite por lote).`,
        'info',
      );
    }
  };

  const runImport = async (numbers: string[]) => {
    if (!boardId || !listId) {
      setError('Escolha o quadro e a lista de destino antes de criar os cartões.');
      return;
    }
    const items = numbers
      .map((number) => candidateByNumber.get(number))
      .filter((item): item is BulkImportCandidate => Boolean(item))
      .slice(0, BULK_IMPORT_MAX_BATCH);
    if (items.length === 0) return;

    cancelRef.current = false;
    setError(null);
    setReport(null);
    setRunning(true);
    setProgress({ done: 0, total: items.length, current: items[0]?.number ?? '' });

    const created: TrelloCard[] = [];
    const failures: ImportFailure[] = [];
    let cancelled = 0;
    const dueIso = fromDateInputValue(due);

    for (let index = 0; index < items.length; index += 1) {
      if (cancelRef.current) {
        cancelled = items.length - index;
        break;
      }
      const item = items[index]!;
      setProgress({ done: index, total: items.length, current: item.number });
      try {
        const card = await callRpc('trello:create-card', {
          name: formatImportedCardTitle(item, titleTemplate),
          description: formatImportedCardDescription(item, includeMetadata),
          processNumber: item.number,
          boardId,
          listId,
          due: dueIso,
          labelIds: selectedLabelIds,
        });
        created.push(card);
      } catch (cause) {
        failures.push({
          number: item.number,
          message: errorMessage(cause),
        });
      }
    }

    setProgress({ done: items.length - cancelled, total: items.length, current: '' });
    setRunning(false);
    setReport({ created, failures, cancelled });

    if (created.length > 0) {
      onImported(created);
    }
    if (failures.length === 0 && cancelled === 0) {
      showToast(`${created.length} cartão(ões) criado(s) no Trello.`, 'success');
    } else if (failures.length > 0) {
      setSelected(new Set(failures.map((item) => item.number)));
      showToast(
        `${created.length} criado(s), ${failures.length} falha(s)${cancelled > 0 ? `, ${cancelled} cancelado(s)` : ''}.`,
        'error',
        7000,
      );
    } else {
      showToast(`${created.length} criado(s); ${cancelled} cancelado(s).`, 'info');
    }
  };

  const overConfirmThreshold = selected.size > BULK_IMPORT_CONFIRM_THRESHOLD;
  const overMaxBatch = selected.size > BULK_IMPORT_MAX_BATCH;
  const emptySource = candidates.length === 0;

  return (
    <Modal
      title="Importar processos do SEI"
      subtitle="Selecione processos por marcador, atribuição, tipo ou marcação na tabela para criar cartões no Trello."
      onClose={running ? () => undefined : onClose}
      closeOnBackdrop={!running}
      className="sf-bulk-import-modal"
      footer={
        <>
          <span className="sf-modal__footer-left">
            {running && progress
              ? `Criando ${progress.done} de ${progress.total}${progress.current ? ` — ${progress.current}` : ''}`
              : `${selected.size} selecionado(s) · limite ${BULK_IMPORT_MAX_BATCH} por lote`}
          </span>
          {running ? (
            <button
              type="button"
              className="sf-btn sf-btn--danger"
              onClick={() => {
                cancelRef.current = true;
              }}
            >
              Cancelar restante
            </button>
          ) : (
            <>
              <button type="button" className="sf-btn" onClick={onClose}>
                {report && report.failures.length === 0 ? 'Fechar' : 'Cancelar'}
              </button>
              {report && report.failures.length > 0 && (
                <button
                  type="button"
                  className="sf-btn sf-btn--primary"
                  onClick={() => void runImport(report.failures.map((item) => item.number))}
                >
                  <Icon name="refresh" size={14} />
                  Tentar novamente ({report.failures.length})
                </button>
              )}
              {(!report || report.failures.length === 0) && (
                <button
                  type="button"
                  className="sf-btn sf-btn--primary"
                  onClick={() => void runImport(Array.from(selected))}
                  disabled={loading || selected.size === 0 || overMaxBatch || !boardId || !listId}
                >
                  <Icon name="download" size={14} />
                  Criar {selected.size > 0 ? `${selected.size} ` : ''}cartão(ões)
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="sf-bulk-import">
        {emptySource ? (
          <div className="sf-bulk-import__empty">
            <Icon name="info" size={20} />
            <div>
              <strong>Nenhum processo encontrado ainda.</strong>
              <p>
                Abra a lista de Controle de Processos do SEI para que a extensão leia os processos,
                marcadores e atribuições automaticamente.
              </p>
              {seiUrl && (
                <a className="sf-btn sf-btn--sm" href={seiUrl} target="_blank" rel="noreferrer">
                  <Icon name="external" size={13} />
                  Abrir o SEI
                </a>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="sf-bulk-import__dest">
              <div className="sf-field">
                <label htmlFor="sf-import-board">Quadro de destino</label>
                <select
                  id="sf-import-board"
                  className="sf-select"
                  value={boardId}
                  onChange={(event) => setBoardId(event.target.value)}
                  disabled={loading || running}
                >
                  {boards.map((board) => (
                    <option key={board.id} value={board.id}>
                      {board.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sf-field">
                <label htmlFor="sf-import-list">Lista de destino</label>
                <select
                  id="sf-import-list"
                  className="sf-select"
                  value={listId}
                  onChange={(event) => setListId(event.target.value)}
                  disabled={loading || running || lists.length === 0}
                >
                  {lists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sf-field">
                <label htmlFor="sf-import-title">Formato do título</label>
                <select
                  id="sf-import-title"
                  className="sf-select"
                  value={titleTemplate}
                  onChange={(event) => setTitleTemplate(event.target.value as TitleTemplate)}
                  disabled={running}
                >
                  {TITLE_TEMPLATE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sf-field">
                <label htmlFor="sf-import-due">Prazo (opcional)</label>
                <input
                  id="sf-import-due"
                  type="date"
                  className="sf-input"
                  value={due}
                  onChange={(event) => setDue(event.target.value)}
                  disabled={running}
                />
              </div>
            </div>

            {labels.length > 0 && (
              <div className="sf-bulk-import__labels">
                <span className="sf-label">Etiquetas opcionais</span>
                <div className="sf-bulk-import__chips">
                  {labels.map((label) => {
                    const active = selectedLabelIds.includes(label.id);
                    return (
                      <button
                        key={label.id}
                        type="button"
                        className={classNames(
                          'sf-bulk-label-chip',
                          active && 'sf-bulk-label-chip--active',
                        )}
                        style={{
                          backgroundColor: labelColorHex(label.color),
                          color: labelTextColor(label.color),
                        }}
                        onClick={() => toggleLabel(label.id)}
                        disabled={running}
                        aria-pressed={active}
                      >
                        {active && <Icon name="check" size={11} />}
                        {label.name || label.color || 'Etiqueta'}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <label className="sf-checkbox">
              <input
                type="checkbox"
                checked={includeMetadata}
                onChange={(event) => setIncludeMetadata(event.target.checked)}
                disabled={running}
              />
              Incluir tipo, atribuição e marcadores na descrição do cartão
            </label>

            <div className="sf-bulk-import__filters">
              <div className="sf-field sf-bulk-import__search">
                <label htmlFor="sf-import-search">Buscar processo</label>
                <input
                  id="sf-import-search"
                  className="sf-input"
                  value={filter.search}
                  onChange={(event) => setFilter((prev) => ({ ...prev, search: event.target.value }))}
                  placeholder="Número, especificação, tipo, atribuição ou marcador…"
                  disabled={running}
                />
              </div>
              <div className="sf-field">
                <label htmlFor="sf-import-assignee">Atribuição</label>
                <select
                  id="sf-import-assignee"
                  className="sf-select"
                  value={filter.assignee}
                  onChange={(event) =>
                    setFilter((prev) => ({ ...prev, assignee: event.target.value }))
                  }
                  disabled={running}
                >
                  <option value="">Todas</option>
                  {facets.assignees.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label} ({item.count})
                    </option>
                  ))}
                  <option value="__none__">Sem atribuição</option>
                </select>
              </div>
              <div className="sf-field">
                <label htmlFor="sf-import-type">Tipo</label>
                <select
                  id="sf-import-type"
                  className="sf-select"
                  value={filter.processType}
                  onChange={(event) =>
                    setFilter((prev) => ({ ...prev, processType: event.target.value }))
                  }
                  disabled={running}
                >
                  <option value="">Todos</option>
                  {facets.types.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label} ({item.count})
                    </option>
                  ))}
                  <option value="__none__">Sem tipo</option>
                </select>
              </div>
            </div>

            {facets.markers.length > 0 && (
              <div className="sf-bulk-import__markers">
                <span className="sf-label">Marcadores do SEI</span>
                <div className="sf-bulk-import__chips">
                  {facets.markers.map((marker) => {
                    const active = filter.markers.includes(marker.value);
                    return (
                      <button
                        key={marker.value}
                        type="button"
                        className={classNames(
                          'sf-chip',
                          'sf-bulk-marker-chip',
                          active && 'sf-chip--accent',
                        )}
                        onClick={() => toggleMarker(marker.value)}
                        disabled={running}
                        aria-pressed={active}
                      >
                        <Icon name="tag" size={11} />
                        {marker.label} ({marker.count})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="sf-bulk-import__toggles">
              <label className="sf-checkbox">
                <input
                  type="checkbox"
                  checked={filter.onlyWithoutCard}
                  onChange={(event) =>
                    setFilter((prev) => ({ ...prev, onlyWithoutCard: event.target.checked }))
                  }
                  disabled={running}
                />
                Somente sem cartão
              </label>
              <label className="sf-checkbox">
                <input
                  type="checkbox"
                  checked={filter.onlyUnread}
                  onChange={(event) =>
                    setFilter((prev) => ({ ...prev, onlyUnread: event.target.checked }))
                  }
                  disabled={running}
                />
                Somente atualizados (não lidos)
              </label>
              {source === 'sei' && (
                <label className="sf-checkbox">
                  <input
                    type="checkbox"
                    checked={filter.onlyCheckedInSei}
                    onChange={(event) =>
                      setFilter((prev) => ({ ...prev, onlyCheckedInSei: event.target.checked }))
                    }
                    disabled={running}
                  />
                  Somente marcados na tabela do SEI
                </label>
              )}
              <span className="sf-bulk-import__spacer" />
              <button
                type="button"
                className="sf-btn sf-btn--sm"
                onClick={selectFiltered}
                disabled={running || visibleCandidates.length === 0}
              >
                Selecionar filtrados (até {BULK_IMPORT_MAX_BATCH})
              </button>
              <button
                type="button"
                className="sf-btn sf-btn--sm sf-btn--ghost"
                onClick={() => setSelected(new Set())}
                disabled={running || selected.size === 0}
              >
                Limpar seleção
              </button>
            </div>

            {overConfirmThreshold && !overMaxBatch && (
              <div className="sf-bulk-import__warning">
                <Icon name="alert" size={14} />
                <span>
                  Você selecionou <strong>{selected.size}</strong> processos. A criação será feita em
                  sequência para respeitar os limites do Trello; você pode cancelar o restante a
                  qualquer momento.
                </span>
              </div>
            )}

            {overMaxBatch && (
              <ErrorState
                message={`Limite excedido: selecione no máximo ${BULK_IMPORT_MAX_BATCH} processos por lote.`}
              />
            )}

            {error && <ErrorState message={error} />}

            {running && progress && (
              <div className="sf-bulk-import__progress" role="status" aria-live="polite">
                <div className="sf-bulk-import__progress-bar">
                  <div
                    className="sf-bulk-import__progress-fill"
                    style={{
                      width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                    }}
                  />
                </div>
                <span>
                  {progress.done} / {progress.total} processados
                  {progress.current ? ` · ${progress.current}` : ''}
                </span>
              </div>
            )}

            {report && (
              <div
                className={classNames(
                  'sf-bulk-import__report',
                  report.failures.length > 0 && 'sf-bulk-import__report--warn',
                )}
              >
                <strong>
                  Resultado: {report.created.length} criado(s) · {report.failures.length} falha(s) ·{' '}
                  {report.cancelled} cancelado(s)
                </strong>
                {report.failures.length > 0 && (
                  <ul>
                    {report.failures.map((failure) => (
                      <li key={failure.number}>
                        {failure.number}: {failure.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {loading ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 0' }}>
                <Spinner />
                <span className="sf-hint">Carregando quadros e listas…</span>
              </div>
            ) : visibleCandidates.length === 0 ? (
              <div className="sf-link-list__empty">
                Nenhum processo corresponde aos filtros selecionados.
              </div>
            ) : (
              <div className="sf-link-list sf-bulk-import__list" role="list">
                {visibleCandidates.map((item) => {
                  const isSelected = selected.has(item.number);
                  const previewTitle = formatImportedCardTitle(item, titleTemplate);
                  return (
                    <label
                      key={item.number}
                      className={classNames(
                        'sf-link-item',
                        isSelected && 'sf-link-item--selected',
                      )}
                      role="listitem"
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleCandidate(item.number)}
                        disabled={running}
                      />
                      <span className="sf-link-item__body">
                        <span className="sf-link-item__name">{previewTitle}</span>
                        <span className="sf-link-item__meta">
                          <span className="sf-chip">{item.number}</span>
                          {item.processType && <span>{item.processType}</span>}
                          {item.assignee && <span>({item.assignee})</span>}
                          {(item.markers ?? []).slice(0, 3).map((marker) => (
                            <span key={marker} className="sf-chip sf-chip--accent">
                              {marker}
                            </span>
                          ))}
                          {item.unread && <span className="sf-chip sf-chip--danger">Atualizado</span>}
                          {item.existingCardCount > 0 && (
                            <span className="sf-chip">
                              {item.existingCardCount} cartão(ões) já vinculado(s)
                            </span>
                          )}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
