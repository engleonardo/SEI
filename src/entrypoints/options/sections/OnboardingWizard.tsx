import type { Settings } from '../../../core/domain/types';
import { Icon } from '../../../ui/icons';
import { Spinner } from './shared';

type StepTab = 'connection' | 'destination' | 'sites';

export function OnboardingWizard({
  settings,
  connected,
  sitePermission,
  connecting = false,
  onConnect,
  onGo,
  onActivateSites,
  onSkip,
  onFinish,
}: {
  settings: Settings;
  connected: boolean;
  sitePermission: boolean | null;
  connecting?: boolean;
  onConnect: () => Promise<void>;
  onGo: (tab: StepTab) => void;
  onActivateSites: () => Promise<boolean>;
  onSkip: () => void;
  onFinish: () => void;
}) {
  const destinationDone = Boolean(settings.defaultBoardId && settings.defaultListId);
  const siteDone =
    settings.allSites ||
    (settings.autoSeiHosts && sitePermission === true) ||
    settings.activatedOrigins.length > 0;

  const steps: Array<{
    id: StepTab | 'finish';
    title: string;
    text: string;
    done: boolean;
    busy?: boolean;
    action?: () => void;
    actionLabel?: string;
  }> = [
    {
      id: 'connection',
      title: 'Conectar ao Trello',
      text: 'Autorize o SEI Flow a usar a sua conta. O login abre em uma aba do Trello e você aceita a permissão.',
      done: connected,
      busy: !connected && connecting,
      action: () => {
        if (connected) onGo('connection');
        else void onConnect();
      },
      actionLabel: connected
        ? 'Revisar conexão'
        : connecting
          ? 'Conectando…'
          : 'Conectar com Trello',
    },
    {
      id: 'destination',
      title: 'Escolher o destino padrão',
      text: 'Defina o quadro e a lista em que os cartões criados pelo SEI serão adicionados.',
      done: destinationDone,
      action: () => onGo('destination'),
      actionLabel: destinationDone ? 'Revisar destino' : 'Escolher destino',
    },
    {
      id: 'sites',
      title: 'Ativar o site do SEI',
      text: 'Diga em quais instalações do SEI a extensão pode aparecer. Você pode ativar um site específico ou todos.',
      done: siteDone,
      action: () => {
        if (!siteDone) void onActivateSites();
        else onGo('sites');
      },
      actionLabel: siteDone ? 'Revisar sites' : 'Ativar sites do SEI',
    },
  ];

  const doneCount = steps.filter((step) => step.done).length;
  const allDone = doneCount === steps.length;

  return (
    <section className="sfo-onboarding-wizard" aria-label="Primeiros passos">
      <div className="sfo-onboarding-wizard__head">
        <span className="sfo-logo" style={{ width: 36, height: 36, borderRadius: 10 }}>
          <Icon name="arrowRight" size={18} />
        </span>
        <div className="sfo-onboarding-wizard__title">
          <h2>Primeiros passos</h2>
          <p>
            {allDone
              ? 'Tudo pronto para usar o SEI Flow no SEI.'
              : `Faltam ${steps.length - doneCount} etapa(s) para o SEI Flow funcionar por completo.`}
          </p>
        </div>
        <button type="button" className="sfo-btn sfo-btn--sm" onClick={onSkip}>
          Pular por agora
        </button>
      </div>

      <ol className="sfo-onboarding-steps">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className={`sfo-onboarding-step${step.done ? ' sfo-onboarding-step--done' : ''}`}
          >
            <span className="sfo-onboarding-step__number" aria-hidden="true">
              {step.done ? <Icon name="check" size={13} /> : index + 1}
            </span>
            <div className="sfo-onboarding-step__body">
              <strong>{step.title}</strong>
              <span>{step.text}</span>
            </div>
            {step.action && (
              <button
                type="button"
                className={`sfo-btn sfo-btn--sm${step.done ? '' : ' sfo-btn--primary'}`}
                onClick={step.action}
                disabled={step.busy}
              >
                {step.busy && <Spinner />}
                {step.actionLabel}
              </button>
            )}
          </li>
        ))}
      </ol>

      {allDone && (
        <div className="sfo-onboarding-wizard__done">
          <button type="button" className="sfo-btn sfo-btn--primary" onClick={onFinish}>
            <Icon name="check" size={14} />
            Concluir configuração
          </button>
        </div>
      )}
    </section>
  );
}
