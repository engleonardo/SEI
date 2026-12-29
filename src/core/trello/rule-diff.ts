import type { TrelloCard } from '../domain/types';
import type {
  RuleRunComplete,
  RuleRunDate,
  RuleRunLabel,
  RuleRunMember,
  RuleRunMove,
  RuleRunText,
} from '../domain/rules';

export interface RuleRunDiffCollectors {
  moves: RuleRunMove[];
  labels: RuleRunLabel[];
  dates: RuleRunDate[];
  completes: RuleRunComplete[];
  descriptions: RuleRunText[];
  names: RuleRunText[];
  members?: RuleRunMember[];
}

export function collectRuleRunDiff(
  before: TrelloCard,
  after: TrelloCard,
  target: RuleRunDiffCollectors,
): void {
  if (after.idList !== before.idList || after.idBoard !== before.idBoard) {
    target.moves.push({
      cardId: after.id,
      cardName: before.name,
      fromListId: before.idList,
      toListId: after.idList,
      fromBoardId: after.idBoard !== before.idBoard ? before.idBoard : undefined,
      toBoardId: after.idBoard !== before.idBoard ? after.idBoard : undefined,
    });
  }

  const beforeLabels = new Set(before.labels.map((label) => label.id));
  const afterLabels = new Set(after.labels.map((label) => label.id));
  for (const label of afterLabels) {
    if (!beforeLabels.has(label)) {
      target.labels.push({ cardId: after.id, cardName: before.name, labelId: label, added: true });
    }
  }
  for (const label of beforeLabels) {
    if (!afterLabels.has(label)) {
      target.labels.push({ cardId: after.id, cardName: before.name, labelId: label, added: false });
    }
  }

  if (target.members) {
    const beforeMembers = new Set(before.idMembers ?? []);
    const afterMembers = new Set(after.idMembers ?? []);
    for (const memberId of afterMembers) {
      if (!beforeMembers.has(memberId)) {
        target.members.push({ cardId: after.id, cardName: before.name, memberId, added: true });
      }
    }
    for (const memberId of beforeMembers) {
      if (!afterMembers.has(memberId)) {
        target.members.push({ cardId: after.id, cardName: before.name, memberId, added: false });
      }
    }
  }

  if ((before.start ?? null) !== (after.start ?? null) || (before.due ?? null) !== (after.due ?? null)) {
    target.dates.push({
      cardId: after.id,
      cardName: before.name,
      previousStart: before.start,
      previousDue: before.due,
      start: after.start,
      due: after.due,
    });
  }

  if (before.dueComplete !== after.dueComplete) {
    target.completes.push({
      cardId: after.id,
      cardName: before.name,
      previous: before.dueComplete,
      value: after.dueComplete,
    });
  }

  if ((before.description ?? '') !== (after.description ?? '')) {
    target.descriptions.push({
      cardId: after.id,
      cardName: before.name,
      previous: before.description ?? '',
      next: after.description ?? '',
    });
  }

  if (before.name !== after.name) {
    target.names.push({
      cardId: after.id,
      cardName: before.name,
      previous: before.name,
      next: after.name,
    });
  }
}
