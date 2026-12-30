import { useEffect, useState } from 'react';
import type { TrelloCard } from '../../core/domain/types';
import type { ProcessCatalog } from '../../core/storage/processes';
import { DashboardCard } from './DashboardCard';
import type { CardGroup } from './model';

export const LIST_INITIAL_VISIBLE_CARDS = 25;
export const LIST_PAGE_SIZE = 25;

export interface ListViewProps {
  groups: CardGroup[];
  catalog: ProcessCatalog;
  pinned: Set<string>;
  boardColors?: Record<string, string>;
  resetKey: string;
  onChanged: (card: TrelloCard) => void;
  onRemoved: (cardId: string) => void;
  onToggleLabel: (labelId: string) => void;
  onProcessesRead: (numbers: string[]) => void;
  onTogglePin: (cardId: string) => void;
}

export function ListView({
  groups,
  catalog,
  pinned,
  boardColors,
  resetKey,
  onChanged,
  onRemoved,
  onToggleLabel,
  onProcessesRead,
  onTogglePin,
}: ListViewProps) {
  const [limits, setLimits] = useState<Record<string, number>>({});

  useEffect(() => {
    setLimits({});
  }, [resetKey]);

  const expandGroup = (groupKey: string, nextLimit: number) => {
    setLimits((previous) => ({ ...previous, [groupKey]: nextLimit }));
  };

  return (
    <>
      {groups.map((group) => {
        const boardIds = new Set(
          group.cards.map((card) => card.idBoard || card.board?.id).filter(Boolean),
        );
        const groupBoardId = boardIds.size === 1 ? Array.from(boardIds)[0] : undefined;
        const dotColor = groupBoardId ? boardColors?.[groupBoardId] : undefined;
        const limit = limits[group.key] ?? LIST_INITIAL_VISIBLE_CARDS;
        const visibleCards = group.cards.slice(0, limit);
        const remaining = Math.max(0, group.cards.length - visibleCards.length);

        return (
          <section key={group.key} className="sdo-section">
            {group.title && (
              <h2>
                <span
                  className={`sdo-dot sdo-dot--${group.tone ?? 'accent'}`}
                  style={dotColor ? { background: dotColor, color: dotColor } : undefined}
                />
                {group.title}
                <span className="sdo-count">{group.cards.length}</span>
                {group.subtitle && <span className="sdo-section__subtitle">{group.subtitle}</span>}
              </h2>
            )}
            <div className="sdo-list">
              {visibleCards.map((card) => (
                <DashboardCard
                  key={`${group.key}:${card.id}`}
                  card={card}
                  catalog={catalog}
                  pinned={pinned.has(card.id)}
                  onChanged={onChanged}
                  onRemoved={onRemoved}
                  onToggleLabel={onToggleLabel}
                  onProcessesRead={onProcessesRead}
                  onTogglePin={onTogglePin}
                />
              ))}
            </div>
            {remaining > 0 && (
              <div className="sdo-list-more">
                <button
                  type="button"
                  className="sdo-list-more__btn"
                  onClick={() => expandGroup(group.key, limit + LIST_PAGE_SIZE)}
                >
                  Mostrar mais (+{Math.min(LIST_PAGE_SIZE, remaining)} · restam {remaining})
                </button>
                {remaining > LIST_PAGE_SIZE && (
                  <button
                    type="button"
                    className="sdo-list-more__all"
                    onClick={() => expandGroup(group.key, group.cards.length)}
                  >
                    Mostrar todos ({group.cards.length})
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}
