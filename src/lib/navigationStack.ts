// Pilha de navegação interna: voltar fecha a camada de cima na hora,
// sem esperar fonte, capa ou qualquer trabalho de fundo.
export type NavLayer =
  | 'editing'
  | 'player'
  | 'catalog'
  | 'websource'
  | 'settings-subpage'
  | 'settings'
  | 'channel'
  | 'profile-subpage'
  | 'tab';

export interface NavState {
  editing: boolean;
  playerExpanded: boolean;
  catalog: boolean;
  webSource: boolean;
  settingsPage: string | null;
  channel: boolean;
  profileSubpage: string;
  activeTab: string;
}

export function navLayers(state: NavState): string[] {
  const layers: string[] = [];
  if (state.activeTab !== 'home') layers.push(`tab:${state.activeTab}`);
  if (state.activeTab === 'profile' && state.profileSubpage !== 'root') {
    layers.push(`profile-subpage:${state.profileSubpage}`);
  }
  if (state.channel) layers.push('channel');
  if (state.settingsPage) {
    layers.push('settings');
    if (state.settingsPage !== 'root') layers.push(`settings-subpage:${state.settingsPage}`);
  }
  if (state.webSource) layers.push('websource');
  if (state.catalog) layers.push('catalog');
  if (state.playerExpanded) layers.push('player');
  if (state.editing) layers.push('editing');
  return layers;
}

export function topNavLayer(state: NavState): NavLayer | null {
  const top = navLayers(state).at(-1);
  if (!top) return null;
  return top.split(':')[0] as NavLayer;
}

// Quantas entradas empurrar no histórico quando a pilha muda pela tela.
// Fechar pela tela devolve entradas (negativo); trocar de aba empurra uma.
export function navHistoryDelta(previous: string[], next: string[]): number {
  const same = previous.length === next.length
    && previous.every((layer, index) => layer === next[index]);
  if (same) return 0;
  const nextExtends = next.length > previous.length
    && previous.every((layer, index) => layer === next[index]);
  if (nextExtends) return next.length - previous.length;
  const previousExtends = previous.length > next.length
    && next.every((layer, index) => layer === previous[index]);
  if (previousExtends) return next.length - previous.length;
  return 1;
}
