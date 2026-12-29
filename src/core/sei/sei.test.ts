import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectPageKind, detectSeiVersion, looksLikeSeiUrl } from './detect';
import { findProcessNumber, findProcessSpecification } from './process-number';
import { findCommandBar, findProcessRows, isRowChecked, parseRowMetadata, parseTooltip } from './rows';

function fixture(name: string): Document {
  const path = join(process.cwd(), 'src', 'test', 'fixtures', name);
  return new DOMParser().parseFromString(readFileSync(path, 'utf8'), 'text/html');
}

describe('SEI content pages', () => {
  it('encontra o número pelo script infraArvoreNo (SEI 4.x)', () => {
    const doc = fixture('sei-content-v4.html');
    expect(findProcessNumber(doc)).toBe('11111.111111/2024-11');
    expect(findProcessSpecification(doc)).toBe('Aquisição de material de escritório');
  });

  it('encontra o número pelo cabeçalho (SEI 3.x)', () => {
    const doc = fixture('sei-content-v3.html');
    expect(findProcessNumber(doc)).toBe('22222.222222/2025-12');
  });

  it('detecta a página de conteúdo e a versão', () => {
    const v4 = fixture('sei-content-v4.html');
    expect(detectPageKind(v4, 'https://sei.exemplo.gov.br/sei/controlador.php?acao=procedimento_visualizar')).toBe(
      'process-content',
    );
    expect(detectPageKind(v4, 'https://sei.exemplo.gov.br/sei/controlador.php?acao=procedimento_trabalhar')).toBe(
      'process-content',
    );
    expect(detectSeiVersion(v4)).toBe('v4');

    const v3 = fixture('sei-content-v3.html');
    expect(detectSeiVersion(v3)).toBe('v3');
  });

  it('detecta a página de lista', () => {
    const doc = fixture('sei-list-v4.html');
    expect(detectPageKind(doc, 'https://sei.exemplo.gov.br/sei/controlador.php?acao=procedimento_controlar')).toBe(
      'process-list',
    );
    expect(detectPageKind(doc, 'https://sei.exemplo.gov.br/sei/controlador.php?acao=procedimento_trabalhar')).toBe(
      'process-list',
    );
  });
});

describe('SEI process list', () => {
  it('encontra as linhas e extrai número e especificação', () => {
    const doc = fixture('sei-list-v4.html');
    const rows = findProcessRows(doc);
    expect(rows).toHaveLength(3);

    const first = rows[0];
    expect(first).toBeDefined();
    expect(first?.querySelector('a')?.textContent?.trim()).toBe('11111.111111/2024-11');
    expect(first?.querySelector('a')?.getAttribute('class')).toContain('processoNaoVisualizado');
  });

  it('encontra a barra de comandos', () => {
    const doc = fixture('sei-list-v4.html');
    expect(findCommandBar(doc)?.id).toBe('divComandos');
  });

  it('faz parse do tooltip do SEI', () => {
    expect(
      parseTooltip("infraTooltipMostrar('Aquisição de material','Processo Administrativo')"),
    ).toEqual({
      specification: 'Aquisição de material',
      processType: 'Processo Administrativo',
    });
    expect(
      parseTooltip("infraTooltipMostrar('Pessoal: Gestão de Alterações')"),
    ).toEqual({
      specification: '',
      processType: 'Pessoal: Gestão de Alterações',
    });
    expect(parseTooltip(null)).toEqual({ specification: '', processType: '' });
  });

  it('extrai atribuição e marcadores sem duplicatas da linha do SEI', () => {
    const doc = new DOMParser().parseFromString(
      `<table><tr>
        <td><a class="processoVisualizado" href="controlador.php?acao=procedimento_trabalhar">11111.111111/2024-11</a></td>
        <td>
          <a href="controlador.php?acao=andamento_marcador_listar" onmouseover="infraTooltipMostrar('Detalhes','Prioritário')"></a>
          <img src="marcador_vermelho.svg" title="Contrato" alt="Contrato" />
          <img src="marcador_dup.svg" title="prioritário" />
        </td>
        <td><a href="controlador.php?acao=procedimento_atribuicao">(usuario.exemplo)</a></td>
      </tr></table>`,
      'text/html',
    );
    const row = doc.querySelector('tr') as HTMLTableRowElement;
    const anchor = row.querySelector('a') as HTMLAnchorElement;
    expect(parseRowMetadata(row, anchor)).toEqual({
      assignee: 'usuario.exemplo',
      markers: ['Prioritário', 'Contrato'],
    });
  });

  it('detecta checkbox marcado na linha do SEI ignorando nós do SEI Flow', () => {
    const doc = new DOMParser().parseFromString(
      `<table>
        <tr id="checked"><td><input type="checkbox" checked /></td></tr>
        <tr id="unchecked"><td><input type="checkbox" /></td></tr>
        <tr id="ignored"><td><div data-sei-flow="true"><input type="checkbox" checked /></div></td></tr>
      </table>`,
      'text/html',
    );
    expect(isRowChecked(doc.querySelector('#checked') as HTMLTableRowElement)).toBe(true);
    expect(isRowChecked(doc.querySelector('#unchecked') as HTMLTableRowElement)).toBe(false);
    expect(isRowChecked(doc.querySelector('#ignored') as HTMLTableRowElement)).toBe(false);
  });
});

describe('looksLikeSeiUrl', () => {
  it('reconhece domínios, caminhos e parâmetros típicos do SEI', () => {
    expect(looksLikeSeiUrl('https://sei.exemplo.gov.br/')).toBe(true);
    expect(looksLikeSeiUrl('https://sistemas.exemplo.gov.br/sei4/controlador.php')).toBe(true);
    expect(looksLikeSeiUrl('https://sistemas.exemplo.gov.br/sip/login.php')).toBe(true);
    expect(looksLikeSeiUrl('https://sistemas.exemplo.gov.br/web/sei/')).toBe(true);
    expect(looksLikeSeiUrl('https://app.sei.exemplo.gov.br/index.php')).toBe(true);
    expect(looksLikeSeiUrl('https://sistema.exemplo.gov.br/app.php?acao=procedimento_controlar')).toBe(true);
    expect(looksLikeSeiUrl('https://sistema.exemplo.gov.br/app.php?infra_sistema=100000100')).toBe(true);
  });

  it('rejeita URLs comuns ou protocolos inválidos', () => {
    expect(looksLikeSeiUrl('https://trello.com/b/123')).toBe(false);
    expect(looksLikeSeiUrl('https://exemplo.gov.br/noticias')).toBe(false);
    expect(looksLikeSeiUrl('chrome://extensions')).toBe(false);
    expect(looksLikeSeiUrl('')).toBe(false);
    expect(looksLikeSeiUrl(null)).toBe(false);
  });
});
