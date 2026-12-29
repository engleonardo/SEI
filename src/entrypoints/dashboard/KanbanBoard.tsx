import { memo, useEffect, useRef, useState } from 'react';
import { useBoardColors } from '../../ui/board-colors';
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import type { TrelloCard } from '../../core/domain/types';
import type { ProcessCatalog } from '../../core/storage/processes';
import { Icon } from '../../ui/icons';
import { classNames } from '../../ui/utils';
import { DashboardCard } from './DashboardCard';
import type { CardGroup } from './model';

export const COLLAPSED_COLUMNS_KEY = 'sei-flow:dashboard:kanban-collapsed:v1';
const INITIAL_VISIBLE_CARDS = 25;
const PAGE_SIZE = 25;

export function loadCollapsedColumns(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_COLUMNS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

export function saveCollapsedColumns(keys: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_COLUMNS_KEY, JSON.stringify(Array.from(keys)));
  } catch {
    // preferência local opcional
  }
}

/**
 * Teclado: cada seta para o lado salta direto para a coluna vizinha,
 * em vez de deslocar 25px (que variava com o tamanho da janela).
 */
const columnKeyboardCoordinateGetter: KeyboardCoordinateGetter = (event, args) => {
  const { currentCoordinates, context } = args;
  const rect = context.collisionRect;
  if (!rect) return undefined;

  const direction = event.code === KeyboardCode.Right ? 1 : event.code === KeyboardCode.Left ? -1 : 0;
  if (direction === 0) return undefined;

  const origin = rect.left + rect.width / 2;
  const targets = context.droppableContainers
    .getEnabled()
    .map((container) => {
      const droppableRect = context.droppableRects.get(container.id);
      if (!droppableRect || !container.data.current?.listId) return null;
      const center = droppableRect.left + droppableRect.width / 2;
      // Ignora a coluna atual: o centro dela quase coincide com o do cartão.
      if (Math.abs(center - origin) < 8) return null;
      if (direction > 0 ? center < origin : center > origin) return null;
      return { center, distance: Math.abs(center - origin) };
    })
    .filter((target): target is { center: number; distance: number } => target !== null)
    .sort((a, b) => a.distance - b.distance);

  const next = targets[0];
  if (!next) return undefined;

  return {
    x: currentCoordinates.x + (next.center - origin),
    y: currentCoordinates.y,
  };
};

interface KanbanBoardProps {
  groups: CardGroup[];
  catalog: ProcessCatalog;
  pinned: Set<string>;
  showBoardSubtitle?: boolean;
  onChanged: (card: TrelloCard) => void;
  onRemoved: (cardId: string) => void;
  onToggleLabel: (labelId: string) => void;
  onProcessesRead: (numbers: string[]) => void;
  onTogglePin: (cardId: string) => void;
  onMoveCard: (cardId: string, targetListId: string) => void | Promise<void>;
  onMoveColumn?: (listId: string, direction: 'left' | 'right') => void;
  canMoveColumns?: boolean;
  onAddCard?: (boardId: string, listId: string) => void;
  canManageLists?: boolean;
  onRenameList?: (listId: string, name: string) => Promise<void>;
  onCreateList?: (name: string) => Promise<void>;
  collapsedKeys?: Set<string>;
  onToggleCollapse?: (groupKey: string) => void;
}

function listIdFromGroup(group: CardGroup): string {
  const index = group.key.indexOf(':');
  return index >= 0 ? group.key.slice(index + 1) : group.key;
}

function boardIdFromGroup(group: CardGroup): string {
  const index = group.key.indexOf(':');
  return index >= 0 ? group.key.slice(0, index) : '';
}

const KanbanCard = memo(function KanbanCard({
  card,
  group,
  catalog,
  pinned,
  onChanged,
  onRemoved,
  onToggleLabel,
  onProcessesRead,
  onTogglePin,
}: {
  card: TrelloCard;
  group: CardGroup;
  catalog: ProcessCatalog;
  pinned: Set<string>;
  onChanged: (card: TrelloCard) => void;
  onRemoved: (cardId: string) => void;
  onToggleLabel: (labelId: string) => void;
  onProcessesRead: (numbers: string[]) => void;
  onTogglePin: (cardId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: card.id,
    data: { card },
  });
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={classNames('sdo-kanban-card', isDragging && 'sdo-kanban-card--dragging')}
      data-board={group.subtitle ?? ''}
    >
      <DashboardCard
        card={card}
        catalog={catalog}
        pinned={pinned.has(card.id)}
        dense
        dragHandle={
          <button
            type="button"
            className="sdo-card__drag"
            {...listeners}
            {...attributes}
            aria-label={`Arrastar cartão ${card.name}`}
            title="Arrastar cartão"
          >
            <Icon name="grip" size={12} />
          </button>
        }
        onChanged={onChanged}
        onRemoved={onRemoved}
        onToggleLabel={onToggleLabel}
        onProcessesRead={onProcessesRead}
        onTogglePin={onTogglePin}
      />
    </div>
  );
});

const KanbanColumn = memo(function KanbanColumn({
  group,
  index,
  total,
  canMoveColumns,
  showBoardSubtitle,
  collapsed,
  onToggleCollapse,
  onMoveColumn,
  onAddCard,
  onRenameList,
  catalog,
  pinned,
  onChanged,
  onRemoved,
  onToggleLabel,
  onProcessesRead,
  onTogglePin,
}: {
  group: CardGroup;
  index: number;
  total: number;
  canMoveColumns: boolean;
  showBoardSubtitle: boolean;
  collapsed: boolean;
  onToggleCollapse: (groupKey: string) => void;
  onMoveColumn?: (listId: string, direction: 'left' | 'right') => void;
  onAddCard?: (boardId: string, listId: string) => void;
  onRenameList?: (listId: string, name: string) => Promise<void>;
  catalog: ProcessCatalog;
  pinned: Set<string>;
  onChanged: (card: TrelloCard) => void;
  onRemoved: (cardId: string) => void;
  onToggleLabel: (labelId: string) => void;
  onProcessesRead: (numbers: string[]) => void;
  onTogglePin: (cardId: string) => void;
}) {
  const listId = listIdFromGroup(group);
  const { setNodeRef, isOver } = useDroppable({
    id: `column:${group.key}`,
    data: { listId },
  });
  const boardColors = useBoardColors();
  const columnBoardId = boardIdFromGroup(group) || group.cards[0]?.idBoard || '';
  const columnDotColor = boardColors.colors[columnBoardId];
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(group.title);
  const [titleBusy, setTitleBusy] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_CARDS);
  const cancelTitleRef = useRef(false);

  const visibleCards = group.cards.slice(0, visibleLimit);
  const remaining = Math.max(0, group.cards.length - visibleCards.length);

  const saveTitle = async () => {
    const next = titleDraft.trim();
    if (!next || next === group.title) {
      cancelTitleRef.current = true;
      setEditingTitle(false);
      setTitleDraft(group.title);
      return;
    }
    setTitleBusy(true);
    try {
      await onRenameList?.(listId, next);
      cancelTitleRef.current = true;
      setEditingTitle(false);
    } finally {
      setTitleBusy(false);
    }
  };

  if (collapsed) {
    return (
      <section
        ref={setNodeRef}
        className={classNames(
          'sdo-kanban-column',
          'sdo-kanban-column--collapsed',
          isOver && 'sdo-kanban-column--over',
        )}
        aria-label={`Coluna ${group.title}`}
      >
        <button
          type="button"
          className="sdo-kanban-column__expand"
          onClick={() => onToggleCollapse(group.key)}
          title={`Expandir coluna ${group.title}`}
          aria-label={`Expandir coluna ${group.title}`}
        >
          <Icon name="expand" size={14} />
          <span
            className="sdo-kanban-column__dot"
            style={columnDotColor ? { background: columnDotColor, color: columnDotColor } : undefined}
          />
          <span className="sdo-kanban-column__count">{group.cards.length}</span>
          <span className="sdo-kanban-column__vertical-title">{group.title}</span>
        </button>
      </section>
    );
  }

  return (
    <section
      ref={setNodeRef}
      className={classNames('sdo-kanban-column', isOver && 'sdo-kanban-column--over')}
      aria-label={`Coluna ${group.title}`}
    >
      <header className="sdo-kanban-column__head">
        <span
          className="sdo-kanban-column__dot"
          style={columnDotColor ? { background: columnDotColor, color: columnDotColor } : undefined}
        />
        {editingTitle ? (
          <input
            className="sdo-kanban-column__title-input"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void saveTitle();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelTitleRef.current = true;
                setTitleDraft(group.title);
                setEditingTitle(false);
              }
            }}
            onBlur={() => {
              if (cancelTitleRef.current) {
                cancelTitleRef.current = false;
                return;
              }
              void saveTitle();
            }}
            autoFocus
            disabled={titleBusy}
            aria-label="Nome da lista"
          />
        ) : (
          <span
            className="sdo-kanban-column__title"
            role={onRenameList ? 'button' : undefined}
            tabIndex={onRenameList ? 0 : undefined}
            onDoubleClick={() => {
              if (!onRenameList) return;
              cancelTitleRef.current = false;
              setTitleDraft(group.title);
              setEditingTitle(true);
            }}
            onKeyDown={(event) => {
              if (!onRenameList || (event.key !== 'Enter' && event.key !== 'F2')) return;
              event.preventDefault();
              cancelTitleRef.current = false;
              setTitleDraft(group.title);
              setEditingTitle(true);
            }}
            title={onRenameList ? `${group.title} — clique duas vezes para renomear` : group.title}
            style={onRenameList ? { cursor: 'text' } : undefined}
          >
            {group.title}
          </span>
        )}
        <span className="sdo-kanban-column__count">{group.cards.length}</span>
        <div className="sdo-kanban-column__actions">
          {canMoveColumns && onMoveColumn && (
            <>
              <button
                type="button"
                onClick={() => onMoveColumn(listId, 'left')}
                disabled={index === 0}
                title="Mover coluna para a esquerda"
                aria-label={`Mover coluna ${group.title} para a esquerda`}
              >
                <Icon name="chevronLeft" size={12} />
              </button>
              <button
                type="button"
                onClick={() => onMoveColumn(listId, 'right')}
                disabled={index === total - 1}
                title="Mover coluna para a direita"
                aria-label={`Mover coluna ${group.title} para a direita`}
              >
                <Icon name="chevronRight" size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onToggleCollapse(group.key)}
            title={`Recolher coluna ${group.title}`}
            aria-label={`Recolher coluna ${group.title}`}
          >
            <Icon name="collapse" size={12} />
          </button>
        </div>
        {showBoardSubtitle && group.subtitle && (
          <span className="sdo-kanban-column__board">{group.subtitle}</span>
        )}
      </header>
      <div className="sdo-kanban-column__body">
        {visibleCards.map((card) => (
          <KanbanCard
            key={card.id}
            card={card}
            group={group}
            catalog={catalog}
            pinned={pinned}
            onChanged={onChanged}
            onRemoved={onRemoved}
            onToggleLabel={onToggleLabel}
            onProcessesRead={onProcessesRead}
            onTogglePin={onTogglePin}
          />
        ))}
        {remaining > 0 && (
          <div className="sdo-kanban-more">
            <button
              type="button"
              className="sdo-kanban-more__btn"
              onClick={() => setVisibleLimit((current) => current + PAGE_SIZE)}
            >
              Mostrar mais (+{Math.min(PAGE_SIZE, remaining)} · restam {remaining})
            </button>
            {remaining > PAGE_SIZE && (
              <button
                type="button"
                className="sdo-kanban-more__all"
                onClick={() => setVisibleLimit(group.cards.length)}
              >
                Mostrar todos ({group.cards.length})
              </button>
            )}
          </div>
        )}
      </div>
      {onAddCard && (
        <button
          type="button"
          className="sdo-kanban-add"
          onClick={() => onAddCard(boardIdFromGroup(group), listId)}
        >
          <Icon name="plus" size={13} />
          Adicionar cartão
        </button>
      )}
    </section>
  );
});

function NewListFooter({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const next = name.trim();
    if (!next) return;
    setBusy(true);
    try {
      await onCreate(next);
      setName('');
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sdo-kanban-footer">
      {open ? (
        <div
          className="sdo-kanban-newlist-form"
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && event.currentTarget.contains(next)) return;
            setName('');
            setOpen(false);
          }}
        >
          <input
            className="sdo-inline-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void submit();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setName('');
                setOpen(false);
              }
            }}
            placeholder="Nome da nova lista"
            autoFocus
            disabled={busy}
            aria-label="Nome da nova lista"
          />
          <button
            type="button"
            className="sfo-btn sfo-btn--sm sfo-btn--primary"
            onClick={() => void submit()}
            disabled={busy || !name.trim()}
          >
            {busy ? <span className="sfo-spinner" /> : <Icon name="plus" size={12} />}
            Criar
          </button>
          <button
            type="button"
            className="sfo-btn sfo-btn--sm"
            onClick={() => {
              setName('');
              setOpen(false);
            }}
            disabled={busy}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="sdo-kanban-newlist"
          onClick={() => setOpen(true)}
          title="Adicionar lista neste quadro"
        >
          <Icon name="plus" size={13} />
          Nova lista
        </button>
      )}
    </div>
  );
}

export function KanbanBoard({
  groups,
  catalog,
  pinned,
  showBoardSubtitle = true,
  onChanged,
  onRemoved,
  onToggleLabel,
  onProcessesRead,
  onTogglePin,
  onMoveCard,
  onMoveColumn,
  canMoveColumns = false,
  onAddCard,
  canManageLists = false,
  onRenameList,
  onCreateList,
  collapsedKeys: controlledCollapsedKeys,
  onToggleCollapse: controlledOnToggleCollapse,
}: KanbanBoardProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinateGetter }),
  );
  const [activeCard, setActiveCard] = useState<TrelloCard | null>(null);
  const [internalCollapsedKeys, setInternalCollapsedKeys] = useState<Set<string>>(() =>
    loadCollapsedColumns(),
  );
  const collapsedKeys = controlledCollapsedKeys ?? internalCollapsedKeys;

  useEffect(() => {
    if (!controlledCollapsedKeys) saveCollapsedColumns(internalCollapsedKeys);
  }, [controlledCollapsedKeys, internalCollapsedKeys]);

  const toggleCollapse = (groupKey: string) => {
    if (controlledOnToggleCollapse) {
      controlledOnToggleCollapse(groupKey);
      return;
    }
    setInternalCollapsedKeys((previous) => {
      const next = new Set(previous);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const collisionDetection: CollisionDetection = (args) => {
    const pointer = pointerWithin(args);
    if (pointer.length > 0) return pointer;
    const intersection = rectIntersection(args);
    return intersection.length > 0 ? intersection : closestCorners(args);
  };

  const handleDragStart = (event: DragStartEvent) => {
    const card = event.active.data.current?.card as TrelloCard | undefined;
    setActiveCard(card ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveCard(null);
    const card = event.active.data.current?.card as TrelloCard | undefined;
    const targetListId = event.over?.data.current?.listId as string | undefined;
    if (!card || !targetListId || card.idList === targetListId) return;
    void onMoveCard(card.id, targetListId);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={handleDragStart}
      onDragCancel={() => setActiveCard(null)}
      onDragEnd={handleDragEnd}
    >
      <div className="sdo-kanban" role="list" aria-label="Quadro Kanban">
        {groups.map((group, index) => (
          <KanbanColumn
            key={group.key}
            group={group}
            index={index}
            total={groups.length}
            canMoveColumns={canMoveColumns}
            showBoardSubtitle={showBoardSubtitle}
            collapsed={collapsedKeys.has(group.key)}
            onToggleCollapse={toggleCollapse}
            onMoveColumn={onMoveColumn}
            onAddCard={onAddCard}
            onRenameList={onRenameList}
            catalog={catalog}
            pinned={pinned}
            onChanged={onChanged}
            onRemoved={onRemoved}
            onToggleLabel={onToggleLabel}
            onProcessesRead={onProcessesRead}
            onTogglePin={onTogglePin}
          />
        ))}
      </div>
      {canManageLists && onCreateList && <NewListFooter onCreate={onCreateList} />}
      <DragOverlay dropAnimation={null}>
        {activeCard ? (
          <div className="sdo-kanban-overlay">
            <Icon name="columns" size={13} />
            {activeCard.name}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
