import { browser } from 'wxt/browser';

/** Permissão ampla usada pela ativação automática de sites que começam com "sei". */
export const BROAD_ORIGINS = ['*://*/*'];

/** Página estática que entrega o código do OAuth ao content script. */
export const OAUTH_CALLBACK_ORIGINS = ['https://engleonardo.github.io/SEI/*'];

export async function hasBroadSiteAccess(): Promise<boolean> {
  try {
    return await browser.permissions.contains({ origins: BROAD_ORIGINS });
  } catch {
    return false;
  }
}

/** Precisa ser chamada a partir de um clique do usuário. */
export async function requestBroadSiteAccess(): Promise<boolean> {
  try {
    return await browser.permissions.request({ origins: BROAD_ORIGINS });
  } catch {
    return false;
  }
}

/**
 * O content script da callback do OAuth precisa rodar em
 * engleonardo.github.io. Em alguns Firefox o host não é liberado só pelo
 * `content_scripts.matches`; pedimos no clique do login, quando ainda há gesto.
 */
export async function requestOAuthCallbackAccess(): Promise<boolean> {
  try {
    if (await browser.permissions.request({ origins: OAUTH_CALLBACK_ORIGINS })) return true;
  } catch {
    // Alguns navegadores recusam "request" para permissão já declarada; confere abaixo.
  }
  try {
    return await browser.permissions.contains({ origins: OAUTH_CALLBACK_ORIGINS });
  } catch {
    return false;
  }
}
