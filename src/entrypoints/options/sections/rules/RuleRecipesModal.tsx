import { useState } from 'react';
import { RULE_RECIPES, type RuleRecipe } from '../../../../core/domain/rule-recipes';
import { Icon } from '../../../../ui/icons';
import { Modal } from '../../../../ui/components/Modal';

const CATEGORY_LABELS: Record<RuleRecipe['category'], string> = {
  fluxo: 'Fluxo',
  sei: 'SEI',
  prazos: 'Prazos',
  qualidade: 'Qualidade',
};

const CATEGORY_ORDER: Array<'all' | RuleRecipe['category']> = [
  'all',
  'fluxo',
  'sei',
  'prazos',
  'qualidade',
];

export function RuleRecipesModal({
  boardName,
  onSelect,
  onClose,
}: {
  boardName: string;
  onSelect: (recipeId: string) => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState<'all' | RuleRecipe['category']>('all');
  const visible =
    category === 'all' ? RULE_RECIPES : RULE_RECIPES.filter((recipe) => recipe.category === category);

  return (
    <Modal
      title="Modelos prontos de automação"
      subtitle={`As regras são adicionadas desativadas no quadro "${boardName || 'selecionado'}" para você revisar antes de ativar.`}
      onClose={onClose}
      footer={
        <button type="button" className="sf-btn" onClick={onClose}>
          Fechar
        </button>
      }
    >
      <div className="sf-recipes-wrap">
        <div className="sf-recipes__filters" role="group" aria-label="Filtrar modelos por categoria">
          {CATEGORY_ORDER.map((item) => {
            const count =
              item === 'all'
                ? RULE_RECIPES.length
                : RULE_RECIPES.filter((recipe) => recipe.category === item).length;
            return (
              <button
                key={item}
                type="button"
                className={`sf-recipes__filter${category === item ? ' is-active' : ''}`}
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
              >
                {item === 'all' ? 'Todos' : CATEGORY_LABELS[item]} ({count})
              </button>
            );
          })}
        </div>

        <div className="sf-recipes">
          {visible.map((recipe) => (
            <article key={recipe.id} className="sf-recipe">
              <div className="sf-recipe__body">
                <div className="sf-recipe__head">
                  <strong className="sf-recipe__title">{recipe.title}</strong>
                  <span className="sf-recipe__tag">{CATEGORY_LABELS[recipe.category]}</span>
                </div>
                <p className="sf-recipe__summary">{recipe.summary}</p>
                <div className="sf-recipe__flow">
                  <div>
                    <strong>Quando:</strong> {recipe.when}
                  </div>
                  <div>
                    <strong>Então:</strong>
                    <ul>
                      {recipe.then.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ul>
                  </div>
                </div>
                <p className="sf-recipe__hint">
                  <strong>Revisar depois:</strong> {recipe.reviewHint}
                </p>
              </div>
              <button
                type="button"
                className="sf-btn sf-btn--sm sf-btn--primary sf-recipe__action"
                onClick={() => onSelect(recipe.id)}
              >
                <Icon name="plus" size={12} />
                Usar modelo
              </button>
            </article>
          ))}
        </div>
      </div>
    </Modal>
  );
}
