import type {
  Rule,
  RuleAttachmentState,
  RuleChecklistState,
  RuleConditionMatchMode,
  RuleDueState,
  RuleMemberState,
  RuleTextMatch,
  RuleTrigger,
} from '../../../../core/domain/rules';
import type { TrelloLabel, TrelloList, TrelloMember } from '../../../../core/domain/types';
import { Icon } from '../../../../ui/icons';
import { LabelMultiSelect } from './LabelMultiSelect';

interface RuleConditionsEditorProps {
  rule: Rule;
  lists: TrelloList[];
  labels: TrelloLabel[];
  members: TrelloMember[];
  onUpdateTrigger: (patch: Partial<RuleTrigger>, debounced?: boolean) => void;
  onCreateLabel?: (name: string, color: string) => Promise<TrelloLabel | null>;
}

export function RuleConditionsEditor({
  rule,
  lists,
  labels,
  members,
  onUpdateTrigger,
  onCreateLabel,
}: RuleConditionsEditorProps) {
  const includeIds = rule.trigger.labelIds ?? [];
  const excludeIds = rule.trigger.excludeLabelIds ?? [];
  const hasIncludeLabels = Array.isArray(rule.trigger.labelIds);
  const hasExcludeLabels = Array.isArray(rule.trigger.excludeLabelIds);
  const hasDueCondition = rule.trigger.dueState !== undefined;
  const hasMultiLists = Array.isArray(rule.trigger.listIds);
  const hasTextMatch = rule.trigger.textMatch !== undefined;
  const hasSeiMeta =
    rule.trigger.seiProcessType !== undefined ||
    rule.trigger.seiSpecification !== undefined ||
    rule.trigger.seiMarker !== undefined ||
    rule.trigger.seiAssignee !== undefined;
  const hasChecklist = rule.trigger.checklistState !== undefined;
  const hasAttachment = rule.trigger.attachmentState !== undefined;
  const hasMembers = rule.trigger.memberState !== undefined;

  const activeCount = [
    hasIncludeLabels,
    hasExcludeLabels,
    hasDueCondition,
    hasTextMatch,
    hasSeiMeta,
    hasChecklist,
    hasAttachment,
    hasMembers,
  ].filter(Boolean).length;

  const matchMode: RuleConditionMatchMode = rule.trigger.matchMode === 'any' ? 'any' : 'all';
  const connector = matchMode === 'any' ? 'OU' : 'E';

  const includeLabelOptions = labels.filter(
    (label) => includeIds.includes(label.id) || !excludeIds.includes(label.id),
  );
  const excludeLabelOptions = labels.filter(
    (label) => excludeIds.includes(label.id) || !includeIds.includes(label.id),
  );

  const selectedListIds = rule.trigger.listIds ?? [];
  const selectedMemberIds = rule.trigger.memberIds ?? [];

  const allConditionsAdded =
    hasIncludeLabels &&
    hasExcludeLabels &&
    hasDueCondition &&
    hasMultiLists &&
    hasTextMatch &&
    hasSeiMeta &&
    hasChecklist &&
    hasAttachment &&
    hasMembers;

  return (
    <>
      {(activeCount > 0 || hasMultiLists) && (
        <div className="sfo-rule__condition-list">
          {hasMultiLists && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">LISTAS</span>
                <strong>Múltiplas listas</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ listIds: undefined })}
                  aria-label="Remover condição múltiplas listas"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div className="sfo-rule__labels">
                {lists.length === 0 ? (
                  <span className="sfo-hint">Nenhuma lista carregada.</span>
                ) : (
                  lists.map((list) => {
                    const checked = selectedListIds.includes(list.id);
                    return (
                      <label
                        key={list.id}
                        className={`sfo-rule__label-chip${checked ? ' sfo-rule__label-chip--active' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...selectedListIds, list.id]
                              : selectedListIds.filter((id) => id !== list.id);
                            onUpdateTrigger({ listIds: next, listId: undefined });
                          }}
                        />
                        {list.name}
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {hasIncludeLabels && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Com etiquetas</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ labelIds: undefined, labelMode: undefined })}
                  aria-label="Remover condição com etiquetas"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <LabelMultiSelect
                labels={includeLabelOptions}
                selectedIds={includeIds}
                onChange={(ids) => {
                  const excludeNext = (rule.trigger.excludeLabelIds ?? []).filter(
                    (id) => !ids.includes(id),
                  );
                  onUpdateTrigger({
                    labelIds: ids,
                    labelMode: ids.length > 1 ? (rule.trigger.labelMode ?? 'any') : undefined,
                    excludeLabelIds: hasExcludeLabels ? excludeNext : undefined,
                  });
                }}
                onCreate={onCreateLabel}
                disabled={!rule.boardId}
                placeholder="Escolha as etiquetas"
                ariaLabel={`Etiquetas exigidas na regra ${rule.name}`}
              />
              <div className="sfo-rule__label-mode">
                <span>O cartão precisa ter</span>
                <label>
                  <input
                    type="radio"
                    name={`${rule.id}-label-mode`}
                    checked={(rule.trigger.labelMode ?? 'any') === 'any'}
                    onChange={() => onUpdateTrigger({ labelMode: 'any' })}
                  />
                  qualquer uma destas
                </label>
                <label>
                  <input
                    type="radio"
                    name={`${rule.id}-label-mode`}
                    checked={rule.trigger.labelMode === 'all'}
                    onChange={() => onUpdateTrigger({ labelMode: 'all' })}
                  />
                  todas estas
                </label>
              </div>
            </div>
          )}

          {hasExcludeLabels && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Sem etiquetas</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ excludeLabelIds: undefined })}
                  aria-label="Remover condição sem etiquetas"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <LabelMultiSelect
                labels={excludeLabelOptions}
                selectedIds={excludeIds}
                onChange={(ids) => {
                  const includeNext = (rule.trigger.labelIds ?? []).filter(
                    (id) => !ids.includes(id),
                  );
                  onUpdateTrigger({
                    excludeLabelIds: ids,
                    labelIds: hasIncludeLabels ? includeNext : undefined,
                    labelMode:
                      hasIncludeLabels && includeNext.length > 1
                        ? (rule.trigger.labelMode ?? 'any')
                        : undefined,
                  });
                }}
                onCreate={onCreateLabel}
                disabled={!rule.boardId}
                placeholder="Escolha as etiquetas proibidas"
                ariaLabel={`Etiquetas proibidas na regra ${rule.name}`}
              />
              <p className="sfo-hint sfo-rule__condition-hint">
                O cartão não pode ter nenhuma destas etiquetas.
              </p>
            </div>
          )}

          {hasDueCondition && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Prazo</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ dueState: undefined })}
                  aria-label="Remover condição de prazo"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <select
                className="sfo-select"
                value={rule.trigger.dueState ?? 'any'}
                onChange={(event) =>
                  onUpdateTrigger({ dueState: event.target.value as RuleDueState })
                }
                aria-label="Condição de prazo"
              >
                <option value="any">Escolha a condição de prazo</option>
                <option value="overdue">Atrasado</option>
                <option value="today">Vence hoje</option>
                <option value="soon">Próximos 7 dias</option>
                <option value="none">Sem prazo</option>
                <option value="complete">Prazo concluído</option>
              </select>
            </div>
          )}

          {hasTextMatch && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Texto no cartão</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ textMatch: undefined })}
                  aria-label="Remover condição de texto"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div className="sfo-rule__inline-grid">
                <select
                  className="sfo-select"
                  value={rule.trigger.textMatch?.target ?? 'both'}
                  onChange={(event) =>
                    onUpdateTrigger({
                      textMatch: {
                        target: event.target.value as RuleTextMatch['target'],
                        mode: rule.trigger.textMatch?.mode ?? 'contains',
                        value: rule.trigger.textMatch?.value ?? '',
                      },
                    })
                  }
                  aria-label="Campo do texto"
                >
                  <option value="both">Título ou descrição</option>
                  <option value="name">Somente título</option>
                  <option value="description">Somente descrição</option>
                </select>
                <select
                  className="sfo-select"
                  value={rule.trigger.textMatch?.mode ?? 'contains'}
                  onChange={(event) =>
                    onUpdateTrigger({
                      textMatch: {
                        target: rule.trigger.textMatch?.target ?? 'both',
                        mode: event.target.value as RuleTextMatch['mode'],
                        value: rule.trigger.textMatch?.value ?? '',
                      },
                    })
                  }
                  aria-label="Modo de comparação de texto"
                >
                  <option value="contains">contém</option>
                  <option value="notContains">não contém</option>
                  <option value="startsWith">começa com</option>
                </select>
                <input
                  className="sfo-input"
                  value={rule.trigger.textMatch?.value ?? ''}
                  onChange={(event) =>
                    onUpdateTrigger(
                      {
                        textMatch: {
                          target: rule.trigger.textMatch?.target ?? 'both',
                          mode: rule.trigger.textMatch?.mode ?? 'contains',
                          value: event.target.value,
                        },
                      },
                      true,
                    )
                  }
                  placeholder="Ex.: urgente, contrato, parecer"
                  aria-label="Texto procurado no cartão"
                />
              </div>
            </div>
          )}

          {hasSeiMeta && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Metadados do SEI</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() =>
                    onUpdateTrigger({
                      seiProcessType: undefined,
                      seiSpecification: undefined,
                      seiMarker: undefined,
                      seiAssignee: undefined,
                    })
                  }
                  aria-label="Remover condição metadados do SEI"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <div className="sfo-rule__meta-grid">
                <input
                  className="sfo-input"
                  value={rule.trigger.seiProcessType ?? ''}
                  onChange={(event) => onUpdateTrigger({ seiProcessType: event.target.value }, true)}
                  placeholder="Tipo (ex.: Licitação, Dispensa)"
                  aria-label="Tipo do processo SEI"
                />
                <input
                  className="sfo-input"
                  value={rule.trigger.seiSpecification ?? ''}
                  onChange={(event) => onUpdateTrigger({ seiSpecification: event.target.value }, true)}
                  placeholder="Especificação contém…"
                  aria-label="Especificação do processo SEI"
                />
                <input
                  className="sfo-input"
                  value={rule.trigger.seiMarker ?? ''}
                  onChange={(event) => onUpdateTrigger({ seiMarker: event.target.value }, true)}
                  placeholder="Marcador (ex.: Prioritário)"
                  aria-label="Marcador do processo SEI"
                />
                <input
                  className="sfo-input"
                  value={rule.trigger.seiAssignee ?? ''}
                  onChange={(event) => onUpdateTrigger({ seiAssignee: event.target.value }, true)}
                  placeholder="Atribuído a (ex.: usuario.sei)"
                  aria-label="Usuário atribuído no SEI"
                />
              </div>
              <p className="sfo-hint sfo-rule__condition-hint">
                Separe múltiplos termos com vírgula. Deixe em branco os campos que não quiser filtrar.
              </p>
            </div>
          )}

          {hasChecklist && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Checklist</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ checklistState: undefined })}
                  aria-label="Remover condição de checklist"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <select
                className="sfo-select"
                value={rule.trigger.checklistState ?? 'any'}
                onChange={(event) =>
                  onUpdateTrigger({ checklistState: event.target.value as RuleChecklistState })
                }
                aria-label="Condição de checklist"
              >
                <option value="any">Qualquer</option>
                <option value="has">Possui checklist</option>
                <option value="none">Sem checklist</option>
                <option value="incomplete">Com itens pendentes</option>
                <option value="complete">100% concluída</option>
              </select>
            </div>
          )}

          {hasAttachment && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Anexos</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ attachmentState: undefined })}
                  aria-label="Remover condição de anexos"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <select
                className="sfo-select"
                value={rule.trigger.attachmentState ?? 'any'}
                onChange={(event) =>
                  onUpdateTrigger({ attachmentState: event.target.value as RuleAttachmentState })
                }
                aria-label="Condição de anexos"
              >
                <option value="any">Qualquer</option>
                <option value="has">Possui anexo(s)</option>
                <option value="none">Sem anexos</option>
              </select>
            </div>
          )}

          {hasMembers && (
            <div className="sfo-rule__condition-card">
              <div className="sfo-rule__condition-head">
                <span className="sfo-rule__and">{connector}</span>
                <strong>Membros</strong>
                <button
                  type="button"
                  className="sfo-icon-btn"
                  onClick={() => onUpdateTrigger({ memberState: undefined, memberIds: undefined })}
                  aria-label="Remover condição de membros"
                  title="Remover condição"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
              <select
                className="sfo-select"
                value={rule.trigger.memberState ?? 'any'}
                onChange={(event) =>
                  onUpdateTrigger({
                    memberState: event.target.value as RuleMemberState,
                    memberIds: event.target.value === 'specific' ? selectedMemberIds : undefined,
                  })
                }
                aria-label="Condição de membros"
              >
                <option value="any">Qualquer</option>
                <option value="assigned">Com responsável</option>
                <option value="unassigned">Sem responsável</option>
                <option value="specific">Com responsável específico</option>
              </select>
              {rule.trigger.memberState === 'specific' && (
                <div className="sfo-rule__labels">
                  {members.length === 0 ? (
                    <span className="sfo-hint">Nenhum membro carregado neste quadro.</span>
                  ) : (
                    members.map((member) => {
                      const checked = selectedMemberIds.includes(member.id);
                      return (
                        <label
                          key={member.id}
                          className={`sfo-rule__label-chip${checked ? ' sfo-rule__label-chip--active' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => {
                              const next = event.target.checked
                                ? [...selectedMemberIds, member.id]
                                : selectedMemberIds.filter((id) => id !== member.id);
                              onUpdateTrigger({ memberIds: next });
                            }}
                          />
                          {member.fullName || member.username}
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="sfo-rule__conditions-bar">
        <div
          className="sfo-rule__logic-toggle"
          role="group"
          aria-label="Como combinar as condições extras"
          title="Define se o cartão precisa atender a todas as condições (E) ou a qualquer uma delas (OU)"
        >
          <button
            type="button"
            className={matchMode === 'all' ? 'is-active' : undefined}
            aria-pressed={matchMode === 'all'}
            onClick={() => onUpdateTrigger({ matchMode: 'all' })}
          >
            E (todas)
          </button>
          <button
            type="button"
            className={matchMode === 'any' ? 'is-active' : undefined}
            aria-pressed={matchMode === 'any'}
            onClick={() => onUpdateTrigger({ matchMode: 'any' })}
          >
            OU (qualquer)
          </button>
        </div>

        <details className="sfo-rule__add-condition">
          <summary>
            <span className="sfo-rule__and">{connector}</span>
            <Icon name="plus" size={12} />
            Adicionar condição
          </summary>
        <div className="sfo-rule__condition-menu">
          {!hasIncludeLabels && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ labelIds: [] });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Com etiquetas
            </button>
          )}
          {!hasExcludeLabels && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ excludeLabelIds: [] });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Sem etiquetas
            </button>
          )}
          {!hasDueCondition && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ dueState: 'any' });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Prazo
            </button>
          )}
          {!hasMultiLists && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ listIds: rule.trigger.listId ? [rule.trigger.listId] : [] });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Múltiplas listas
            </button>
          )}
          {!hasTextMatch && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ textMatch: { target: 'both', mode: 'contains', value: '' } });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Texto no cartão
            </button>
          )}
          {!hasSeiMeta && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ seiProcessType: '' });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Metadados do SEI
            </button>
          )}
          {!hasChecklist && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ checklistState: 'has' });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Checklist
            </button>
          )}
          {!hasAttachment && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ attachmentState: 'has' });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Anexos
            </button>
          )}
          {!hasMembers && (
            <button
              type="button"
              onClick={(event) => {
                onUpdateTrigger({ memberState: 'assigned' });
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              Membros
            </button>
          )}
          {allConditionsAdded && (
            <span className="sfo-hint">Todas as condições disponíveis já foram adicionadas.</span>
          )}
        </div>
        </details>
      </div>
    </>
  );
}
