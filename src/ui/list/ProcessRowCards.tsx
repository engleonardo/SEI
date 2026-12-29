import { memo } from 'react';
import { shallowArrayEqual, useStoreSelector } from '../store';
import { CardStack } from '../components/CardStack';
import { classNames } from '../utils';
import {
  EMPTY_CARDS,
  addCards,
  listStore,
  loadList,
  removeCard,
  toggleLabelFilter,
  updateCard,
} from './store';

export const ProcessRowCards = memo(function ProcessRowCards({
  processNumber,
  compact = true,
  highlight = false,
}: {
  processNumber: string;
  compact?: boolean;
  highlight?: boolean;
}) {
  const cards = useStoreSelector(
    listStore,
    (state) => state.cardsByProcess.get(processNumber) ?? EMPTY_CARDS,
    shallowArrayEqual,
  );
  const activeLabels = useStoreSelector(listStore, (state) => state.filters.labelIds);
  if (cards.length === 0) return null;

  return (
    <div className={classNames('sf-detail-strip', highlight && 'sf-detail-strip--highlight')}>
      <CardStack
        processNumber={processNumber}
        cards={cards}
        compact={compact}
        highlight={highlight}
        showHeader={false}
        activeLabels={activeLabels}
        onToggleLabel={toggleLabelFilter}
        onReload={() => void loadList()}
        onChanged={updateCard}
        onRemoved={removeCard}
        onAdded={addCards}
      />
    </div>
  );
});
