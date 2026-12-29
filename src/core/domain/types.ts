export type TrelloColor =
  'green' | 'yellow' | 'orange' | 'red' | 'purple' | 'blue' | 'sky' | 'lime' | 'pink' | 'black' | 'null';

export interface TrelloLabel {
  id: string;
  name: string;
  color: string | null;
  idBoard?: string;
}

export interface TrelloBoard {
  id: string;
  name: string;
  dateLastActivity?: string | null;
}

export interface TrelloList {
  id: string;
  name: string;
  pos?: number;
}

export interface TrelloChecklistItem {
  id: string;
  name: string;
  state: 'complete' | 'incomplete';
  pos?: number;
}

export interface TrelloChecklist {
  id: string;
  name: string;
  idCard: string;
  checkItems: TrelloChecklistItem[];
}

export interface TrelloCommentAuthor {
  id?: string;
  fullName: string;
  username?: string;
  initials?: string;
  avatarUrl?: string | null;
}

/** Comentário do cartão (ação `commentCard` do Trello). */
export interface TrelloComment {
  id: string;
  date: string;
  text: string;
  author: TrelloCommentAuthor | null;
}

export interface TrelloAttachment {
  id: string;
  name: string;
  url: string;
  bytes?: number | null;
  date?: string | null;
  mimeType?: string | null;
  isUpload?: boolean;
}

export interface TrelloMember {
  id: string;
  fullName: string;
  username: string;
  initials?: string;
  avatarUrl?: string | null;
}

export interface TrelloCardApi {
  id: string;
  name: string;
  desc: string;
  shortUrl?: string;
  start?: string | null;
  due?: string | null;
  dueComplete?: boolean;
  idBoard?: string;
  idList?: string;
  idChecklists?: string[];
  idMembers?: string[];
  labels?: TrelloLabel[];
  dateLastActivity?: string | null;
  board?: { id: string; name: string } | null;
  list?: { id: string; name: string; pos?: number } | null;
  badges?: {
    attachments?: number;
    checkItems?: number;
    checkItemsChecked?: number;
    comments?: number;
    description?: boolean;
  } | null;
  closed?: boolean;
}

export interface TrelloCard {
  id: string;
  name: string;
  desc: string;
  description: string;
  shortUrl: string;
  start: string | null;
  due: string | null;
  dueComplete: boolean;
  idBoard: string;
  idList: string;
  idChecklists: string[];
  idMembers: string[];
  labels: TrelloLabel[];
  board: TrelloBoard | null;
  list: TrelloList | null;
  links: string[];
  hasChecklist: boolean;
  /** Itens do checklist e quantos estão concluídos (badges do Trello). */
  checklistItems?: number;
  checklistChecked?: number;
  /** Quantidade de anexos informada pelos badges do Trello. */
  attachmentCount?: number;
  /** Quantidade de comentários informada pelos badges do Trello. */
  commentCount?: number;
  lastActivity: string | null;
  closed?: boolean;
}

export interface CardPatch {
  name?: string;
  description?: string;
  start?: string | null;
  due?: string | null;
  dueComplete?: boolean;
  idBoard?: string;
  idList?: string;
}

export interface BulkLinkResult {
  cardId: string;
  status: 'linked' | 'already' | 'error';
  message?: string;
  card?: TrelloCard;
}

export type ThemePreference = 'auto' | 'light' | 'dark';

export interface Settings {
  appKey: string;
  appToken: string;
  defaultBoardId: string;
  defaultBoardName: string;
  defaultListId: string;
  defaultListName: string;
  activatedOrigins: string[];
  allSites: boolean;
  autoSeiHosts: boolean;
  theme: ThemePreference;
  compact: boolean;
  notificationsEnabled: boolean;
  /** Usuário escolheu seguir sem conectar o Trello. */
  skipTrello?: boolean;
  autoRefreshMinutes: number;
  /** Cor de identificação por quadro (id do quadro para cor hexadecimal). */
  boardColors?: Record<string, string>;
  /** Aplica a cor do quadro também aos cartões, além da bolinha da lista. */
  boardColorCards?: boolean;
  /** Primeiro acesso concluído ou dispensado pelo usuário. */
  onboardingDone?: boolean;
}

export interface ConnectionInfo {
  id: string;
  username: string;
  fullName: string;
  boardCount: number;
}

export type SeiPageKind = 'process-list' | 'process-content' | 'unknown';

export interface SeiProcessRow {
  row: HTMLTableRowElement;
  anchor: HTMLAnchorElement;
  processNumber: string;
  specification: string;
  processType: string;
  url: string;
  origin: string;
  highlight: boolean;
  assignee?: string;
  markers?: string[];
}
