import { useEffect, useMemo, useState } from 'react';
import type { Rule } from '../../../../core/domain/rules';
import type { TrelloCard } from '../../../../core/domain/types';
import { callRpc, errorMessage } from '../../../../core/messaging/client';
import { Icon } from '../../../../ui/icons';
import { Modal } from '../../../../ui/components/Modal';

interface TestResult {
  matched: boolean;
  wouldChange: boolean;
  triggerMatches: boolean;
  reasons: Array<{ id: string; label: string; passed: boolean; detail: string }>;
  changes: string[];
}

export function RuleTesterModal({
  rule,
  onClose,
}: {
  rule: Rule;
  onClose: () => void;
}) {
  const [cards, setCards] = useState<TrelloCard[]>([]);
  const [loadingCards, setLoadingCards] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedCardId, setSelectedCardId] = useState('');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingCards(true);
    setError(null);
    callRpc('trello:board-cards', { boardId: rule.boardId, fresh: false })
      .then((list) => {
        if (!active) return;
        setCards(list);
        if (list[0]?.id) setSelectedCardId(list[0].id);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoadingCards(false);
      });
    return () => {
      active = false;
    };
  }, [rule.boardId]);

  const filteredCards = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('pt-BR');
    if (!query) return cards;
    return cards.filter(
      (card) =>
        card.name.toLocaleLowerCase('pt-BR').includes(query) ||
        card.links.some((link) => link.includes(query)) ||
        (card.list?.name ?? '').toLocaleLowerCase('pt-BR').includes(query),
    );
  }, [cards, search]);

  const runTest = async () => {
    if (!selectedCardId) return;
    setTesting(true);
    setError(null);
    try {
      const next = await callRpc('rules:test-card', { rule, cardId: selectedCardId });
      setResult(next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal
      title="Testar regra em um cartão"
      subtitle={`Simulação somente leitura para "${rule.name || 'Nova regra'}". Nenhuma alteração é feita no Trello.`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="sf-btn" onClick={onClose}>
            Fechar
          </button>
          <button
            type="button"
            className="sf-btn sf-btn--primary"
            onClick={() => void runTest()}
            disabled={testing || !selectedCardId}
          >
            {testing ? <span className="sf-spinner" /> : <Icon name="check" size={14} />}
            Simular
          </button>
        </>
      }
    >
      <div className="sfo-tester">
        <div className="sf-field">
          <label htmlFor="sfo-tester-search">Filtrar cartões do quadro</label>
          <input
            id="sfo-tester-search"
            className="sf-input"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Nome do cartão, lista ou processo SEI"
            disabled={loadingCards}
          />
        </div>
        <div className="sf-field">
          <label htmlFor="sfo-tester-card">Cartão</label>
          <select
            id="sfo-tester-card"
            className="sf-input"
            value={selectedCardId}
            onChange={(event) => {
              setSelectedCardId(event.target.value);
              setResult(null);
            }}
            disabled={loadingCards || filteredCards.length === 0}
          >
            {filteredCards.length === 0 && (
              <option value="">{loadingCards ? 'Carregando cartões…' : 'Nenhum cartão encontrado'}</option>
            )}
            {filteredCards.slice(0, 150).map((card) => (
              <option key={card.id} value={card.id}>
                {card.name}
                {card.list?.name ? ` · ${card.list.name}` : ''}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <p className="sf-hint" style={{ margin: 0, color: 'var(--sf-danger)' }}>
            {error}
          </p>
        )}

        {result && (
          <div className="sfo-tester__result">
            <div className={`sfo-tester__banner${result.matched ? ' is-match' : ' is-skip'}`}>
              <Icon name={result.matched ? 'check' : 'alert'} size={14} />
              <strong>
                {result.matched
                  ? result.wouldChange
                    ? 'A regra dispararia neste cartão.'
                    : 'Condições atendidas, mas não há alteração pendente.'
                  : 'A regra não dispararia neste cartão agora.'}
              </strong>
            </div>

            <ul className="sfo-tester__checks">
              {result.reasons.map((reason) => (
                <li key={reason.id} className={reason.passed ? 'is-ok' : 'is-fail'}>
                  <Icon name={reason.passed ? 'check' : 'close'} size={12} />
                  <strong>{reason.label}:</strong>
                  <span>{reason.detail}</span>
                </li>
              ))}
            </ul>

            <div className="sfo-tester__changes">
              <strong>Ações previstas:</strong>
              {result.changes.length === 0 ? (
                <p className="sfo-hint" style={{ margin: 0 }}>
                  Nenhuma ação alteraria este cartão.
                </p>
              ) : (
                <ul>
                  {result.changes.map((change, index) => (
                    <li key={`${change}-${index}`}>{change}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
