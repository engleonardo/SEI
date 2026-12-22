# Changelog

Todas as mudanças relevantes deste projeto são documentadas aqui.
O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa [SemVer](https://semver.org/lang/pt-BR/).

## [1.9.1] - 2026-12-22

### Adicionado

- **Filtros nas regras**: busca por nome, gatilho, lista, etiqueta ou ação, filtro Todas/Ativas/Inativas, ordenação, agrupamento por gatilho e contador de regras visíveis.
- **Preferências em sub-abas**: Interface, Cores dos quadros, Etiquetas e Modelos de checklist.
- **Backup e importação em sub-abas**: Exportar e Importar.
- **Salvar cores** em Cores dos quadros, com Cancelar e aviso de alterações não salvas.
- Seletor visual de cores no editor de etiquetas e bolinha de cor em cada etiqueta.
- Link do **Manual do usuário** também no rodapé do dashboard.
- Verificação de permissão do site no Diagnóstico.

### Corrigido

- **Cores dos quadros no Kanban**: a bolinha das colunas agora usa a cor de cada quadro.
- **Diagnóstico com OAuth**: a conexão aparece como conectada e o backup/importação reconhecem credenciais OAuth.
- **Importação entre contas**: o quadro e a lista padrão do backup são remapeados para os equivalentes no destino.
- **Primeira sincronização**: cores vazias de um navegador novo não sobrescrevem mais as cores reais do remoto.
- **Ciência dos processos**: o envio do mapa de vistos não marca mais a configuração local como já sincronizada, evitando perder alterações remotas.
- **Regras**: criar ou duplicar uma regra limpa filtros que poderiam escondê-la; barra de filtros só aparece quando o quadro tem regras.
- **Primeiros passos**: não aparece por um instante em conta já configurada.
- **Etiquetas**: removida a opção inválida de “sem cor” no envio ao Trello.
- Rodapé do manual corrigido para a versão atual.

## [1.9.0] - 2026-12-22

### Adicionado

- **Guia de primeiros passos**: ao instalar, as Opções abrem com o roteiro Conectar, Destino e Ativar sites, com opção de pular e sem reabrir para conta já configurada.
- **Cores por quadro**: cor de identificação por quadro sincronizada pela conta, aplicada à bolinha da lista no dashboard, com opção de faixa colorida nos cartões do dashboard, do painel e da lista.
- **Editor de etiquetas reais do Trello** em Preferências: criar, renomear, trocar a cor e excluir etiquetas do quadro.
- **Modelos de checklist também em Preferências**, espelhados com a aba Regras.
- **Backup completo**: exporta cores dos quadros e o catálogo de quadros, listas e etiquetas usados pelas regras e cores.
- **Importação inteligente**: quando falta quadro, lista ou etiqueta, o usuário escolhe criar o que falta no Trello ou aplicar só ao que já existe, com relatório do que foi criado e ignorado.
- **Diagnóstico com Verificações**: conexão, destino, sites, regras, modelos e catálogo de processos, além de contagens no texto copiado.
- Link **Manual do usuário** em Opções → Links úteis.

### Alterado

- **Opções reorganizadas**: Conexão (com abas Conexão, Destino e Sites do SEI), Regras, Preferências (interface, cores dos quadros, etiquetas e modelos de checklist), Backup e importação e Diagnóstico.
- **Avisos de conflito entre regras** mais precisos: só aparecem quando as condições de etiqueta e prazo podem atingir os mesmos cartões.

### Corrigido

- **Cartões demorando no painel do SEI**: cache do processo mantido e atualizado ao criar ou vincular cartões; cartões de quadros secundários não dependem mais da indexação da busca do Trello.
- **Atualizado vermelho permanecendo na lista**: a lista limpa o destaque quando o processo é marcado como visto, e a ciência é sincronizada entre navegadores.
- Mensagem da vinculação em lote corrigida para indicar a descrição do cartão.
- README alinhado ao login OAuth como opção recomendada.

## [1.8.4] - 2026-12-06

### Adicionado

- **Regras por etiqueta com inclusão e exclusão**: “Com as etiquetas” (qualquer uma/todas) e “Sem as etiquetas”, sem permitir a mesma etiqueta nos dois lados.
- **Criação de etiqueta no seletor de regras**, com nome e cor.
- **Ação “Alterar descrição do cartão”**: adicionar acima, adicionar abaixo ou substituir, usando o mesmo editor de texto do cartão.
- **Ação “Alterar nome do cartão”**: adicionar antes, adicionar depois ou substituir.
- **Condição de prazo** (atrasado, vence hoje, sem prazo, concluído) e **condição de lista para qualquer gatilho**.
- **Mover para o fim da lista**.
- **Datas relativas à data atual do cartão** e opção **“só se estiver vazio”**.
- **Condições recolhíveis** em “E + Adicionar condição”, com blocos removíveis.
- **Modelos de checklist** na aba Regras: criar, conferir, editar e remover.
- **Avisos de conflito** entre regras que disputam o mesmo cartão (movimento, etiquetas, datas, conclusão, descrição ou nome).
- Botão **Nova regra** também no topo da tela.

### Corrigido

- **Editor de descrição no modal de novo cartão**: o `contentEditable` dentro do portal do React no Firefox não aplicava Backspace nem substituição de seleção. O modal agora é inline e a edição funciona.
- **Sincronização de modelos de checklist**: primeiro push de um navegador novo preserva regras/modelos do remoto; reparo automático de modelos ausentes quando uma regra aponta para eles.
- **Login OAuth no Firefox**: o host da página de callback é liberado no manifest/permissão, evitando ficar “conectando” após o aceite.
- Regras novas começam sem nome, ações ou gatilho pré-selecionado; a lista de etiquetas e o menu de condições fecham ao clicar fora.
- Validações para impedir adicionar/remover a mesma etiqueta, etiqueta repetida em “Com/Sem”, topo/fim juntos, listas de destino diferentes, datas conflitantes e conclusão/reabertura na mesma regra.

### Alterado

- **Firefox**: a permissão do host `engleonardo.github.io/SEI/*` é necessária para o callback OAuth. No Chrome/Edge ela é opcional e solicitada no clique de login.
- **Persistência/sync**: as novas ações e campos entram em `saveRules`, no quadro de configuração, no backup e na cópia de regras entre quadros.
- **Desfazer**: alterações de descrição e nome entram no histórico e são revertidas com segurança.

## [1.8.3] - 2026-12-02

### Adicionado

- **Tema automático** agora aparece nas Preferências e acompanha o tema do sistema também nos cartões injetados no SEI.
- **Filtro “Todos”** na opção “Vínculo com o SEI” do dashboard.
- **Renomear coluna do Kanban por teclado** (Enter ou F2) e indicador visível de foco no editor de descrição.
- Aviso quando o “Aplicar agora” conclui com cartões que falharam, em vez de reportar sucesso integral.

### Corrigido

- **Desvincular cartão** não remove mais o cartão da lista quando ainda há outro processo vinculado.
- **Desfazer regra** agora reverte etiquetas e também cartões sem vínculo com o SEI.
- **Novidade do SEI não é consumida em falha**: lista de destino removida, modelo de checklist excluído, erro de leitura ou falha em um quadro mantêm o processo pendente para nova tentativa.
- **Regras não duplicam ações** quando duas leituras do Trello acontecem ao mesmo tempo (dashboard + painel do SEI); leituras “fresh” e merges de snapshot são serializados.
- **Aplicar agora** lê o quadro da própria regra, ignora cache/busca antiga e não executa regras automáticas na prévia.
- **Retry de novidade** volta a acontecer quando o envio ou as regras falham.
- **Sincronização**: snapshot e settings não perdem escritas concorrentes; pull não sobrescreve edição feita durante a leitura do remoto; regras ausentes no remoto preservam as locais; quadro/lista de configuração são encontrados pelo ID salvo mesmo após renomear.
- **Logout e modo sem Trello** limpam os modelos de checklist; backup importado no modo sem Trello não é apagado ao sair do modo; migração legada remove tokens do `storage.sync`.
- **OAuth** não ressuscita sessão após logout nem sobrescreve o login de outra conta.
- **POST** de comentário/checklist/cartão não é repetido em timeout/5xx, evitando duplicatas.
- **Dashboard**: filtro “Concluídos” voltou a funcionar e as métricas usam o escopo do quadro, não a lista já filtrada.
- **Filtros** limpam a busca e contam corretamente; no dashboard, o quadro é escopo e não filtro.
- **Modais**: foco inicial correto, Tab fica preso, Esc fecha só o modal do topo e o foco anterior é restaurado dentro do Shadow DOM.
- **Checklist e anexos** atualizam os contadores do cartão após adicionar, remover ou concluir itens.
- **Novo cartão** não fica invisível quando uma etiqueta falha ao ser aplicada.
- **Compartilhar**, **vínculo em lote**, **sugestão de origem em Sites** e **renomear coluna** não usam mais respostas/estados atrasados.
- **Descrição**: blocos `<div>` do navegador preservam quebras, colar imagem sem texto não é bloqueado silenciosamente e as setas ficam contidas também em checkbox/radio do Shadow DOM.

### Alterado

- A versão do Firefox volta a seguir o `package.json` (o hotfix 1.8.2.1 era exclusivo da 1.8.2).
- Nenhuma permissão nova foi adicionada.

## [1.8.2.1] - 2026-11-30

### Corrigido

- **Firefox desktop mínimo 115 (ESR)**: o manifest do Firefox passou a declarar `strict_min_version: 115.0`, permitindo instalar no Firefox 115.41.0. A versão do pacote/repositório continua **1.8.2**; apenas o manifest do Firefox usa 1.8.2.1. Android continua 142+.
- No Firefox 115–126 o login por aba pode exigir liberação manual do host `engleonardo.github.io`; a opção **APP-KEY/TOKEN manual** continua disponível.

## [1.8.2] - 2026-11-30

### Corrigido

- **Destino/lista padrão agora é sincronizado imediatamente** com o quadro de configuração do Trello; ao abrir em outro navegador, a lista padrão aparece sem precisar recarregar.
- **Tela de Opções atualiza após o pull**: destino, lista e regras refletem o que veio da conta, não só o tema.
- **Backup importado agora é enviado ao Trello**, em vez de ficar só no navegador local.
- **Modelos de checklist não são apagados** ao puxar uma configuração antiga que ainda não tinha o campo de modelos.
- **Cancelar a edição de um item da checklist com Esc** não salva o texto por engano.

### Alterado

- Dependências de desenvolvimento atualizadas (`@playwright/test`, `@testing-library/user-event`, `prettier`, `typescript-eslint` e `vitest`).

## [1.8.1] - 2026-11-27

### Adicionado

- **Modelos de checklist reutilizáveis**: salve uma checklist como modelo ou crie um modelo novo (nome + itens) e aplique em outros cartões.
- **Ação de regra “Aplicar modelo de checklist”**: aplica o modelo automaticamente quando o cartão atende aos critérios, sem duplicar uma checklist com o mesmo nome.
- **Edição de checklist**: modelos podem ser editados (nome, textos e ordem); itens da checklist do cartão podem ter o texto editado e ser reordenados com setas, refletindo no Trello.
- **Comentários no dashboard**: leia autor, data e texto e comente no cartão sem abrir o Trello; o contador usa os badges do cartão.
- **Filtro rápido “Com cartão”** no “Controle de processos”, com contagem “X de Y processos · Z cartões” quando há filtro ativo.

### Alterado

- **Descrição no painel do processo** com a mesma formatação do dashboard (12px, linha 1.45 e margens de parágrafo), sem linhas extras.
- **Ações destrutivas discretas**: lixeira sozinha na linha de baixo à esquerda no dashboard; desvincular/excluir em linha própria abaixo das demais ações no painel do processo.

### Corrigido

- **Comentário da regra não perde mais espaços**: o texto é salvo exatamente como digitado e a tela não recarrega durante a digitação.
- **Checklist automática**: a regra não cria uma checklist duplicada quando o cartão já tem uma com o mesmo nome.
