import { RULE_RECIPES, type RuleRecipe } from '../../../../core/domain/rule-recipes';
import { Icon } from '../../../../ui/icons';
import { Modal } from '../../../../ui/components/Modal';

const CATEGORY_LABELS: Record<RuleRecipe['category'], string> = {
  prazos: 'Prazos',
  sei: 'SEI',
  fluxo: 'Fluxo',
  qualidade: 'Qualidade',
};

export function RuleRecipesModal({
  boardName,
  onSelect,
  onClose,
}: {
  boardName: string;
  onSelect: (recipeId: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Modelos prontos de automação"
      subtitle={`As regras serão criadas desativadas no quadro "${boardName || 'selecionado'}" para você revisar antes de ativar.`}
      onClose={onClose}
      footer={
        <button type="button" className="sf-btn" onClick={onClose}>
          Fechar
        </button>
      }
    >
      <div className="sfo-recipes">
        {RULE_RECIPES.map((recipe) => (
          <article key={recipe.id} className="sfo-recipe">
            <div className="sfo-recipe__body">
              <div className="sfo-recipe__head">
                <strong>{recipe.title}</strong>
                <span className="sfo-recipe__tag">{CATEGORY_LABELS[recipe.category]}</span>
              </div>
              <p>{recipe.description}</p>
            </div>
            <button
              type="button"
              className="sfo-btn sfo-btn--sm sfo-btn--primary"
              onClick={() => onSelect(recipe.id)}
            >
              <Icon name="plus" size={12} />
              Usar modelo
            </button>
          </article>
        ))}
      </div>
    </Modal>
  );
}
