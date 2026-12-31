// Nome limpo de episódio para exibição. O nome bruto da fonte continua
// guardado por dentro para vincular, mas nunca aparece na tela: episódio
// é "Episódio 1", "Episódio 2"... e em Continuar assistindo é
// "Luzia episódio 1". Sem nome aleatório, sem interrogação.

import { officialPtTitle } from './ptTitles.js';
import { cleanWorkTitle } from './titleParser.js';
import { isCodeJunkTitle, isWorkTitle } from './workFilter.js';

export function workDisplayTitle(item: {
  title?: string; seriesTitle?: string; channelName?: string; titleIsCustom?: boolean;
  rawTitle?: string; folderName?: string; description?: string; episodeNumber?: number;
  source?: string; videoKey?: string; posterSearchTitle?: string;
}): string {
  const raw = (item.seriesTitle && item.seriesTitle !== item.channelName && item.title === item.seriesTitle
    ? item.seriesTitle : item.title || item.seriesTitle || '').trim();
  if (item.titleIsCustom && raw && !isCodeJunkTitle(raw)) return raw;
  // Card do catálogo já tem nome oficial (inclusive número, tipo 1917).
  // Se o nome salvo é código lixo, cai para o nome real guardado abaixo.
  if (item.source === 'catalog' && !(item.videoKey || '').includes('_fonte_')
    && raw && !isCodeJunkTitle(raw)) {
    return officialPtTitle(cleanWorkTitle(raw) || raw);
  }
  // Nome igual ao do catálogo vincula; na tela só o nome real limpo.
  // Código aleatório (YYJ e afins) nunca aparece: cai para o nome real
  // guardado (arquivo/pasta/título antes do link) ou um nome genérico.
  const candidates = [
    raw,
    item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : '',
    item.folderName || '',
    item.rawTitle || '',
    item.posterSearchTitle || '',
    (item.description || '').split('\n')[0] || '',
  ];
  for (const candidate of candidates) {
    const clean = cleanWorkTitle(candidate || '');
    if (clean && isWorkTitle(clean)) return officialPtTitle(clean);
  }
  return '';
}

export interface EpisodeTitleParts {
  title?: string;
  seriesTitle?: string;
  channelName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  titleIsCustom?: boolean;
  rawTitle?: string;
  folderName?: string;
  description?: string;
  source?: string;
  videoKey?: string;
  posterSearchTitle?: string;
}

export function cleanEpisodeLabel(seasonNumber?: number, episodeNumber?: number): string {
  if (!episodeNumber) return '';
  return seasonNumber && seasonNumber > 1
    ? `T${seasonNumber} · Episódio ${episodeNumber}`
    : `Episódio ${episodeNumber}`;
}

function cleanSeriesDisplayName(item: EpisodeTitleParts): string {
  const candidates = [
    item.seriesTitle && item.seriesTitle !== item.channelName ? item.seriesTitle : '',
    item.title || '',
    item.folderName || '',
    item.rawTitle || '',
    item.posterSearchTitle || '',
    (item.description || '').split('\n')[0] || '',
    item.seriesTitle || '',
  ];
  for (const candidate of candidates) {
    const raw = String(candidate || '').trim();
    // Legenda só de episódio ("13x1", "Temporada 2 Ep 3", "?") ou código
    // lixo não é nome; outro campo com nome real ainda salva a série.
    if (!raw || isCodeJunkTitle(raw) || /^[?\s._\-–—:|,[\](){}0-9xX]+$/.test(raw)) continue;
    if (/^(?:temporada|season|series|temp|epis[oó]dio|episode|cap[ií]tulo|parte)\b/i.test(raw)
      && /\d/.test(raw) && raw.replace(/[^a-zà-ÿ]/gi, '').length <= 12) continue;
    const clean = cleanWorkTitle(raw).slice(0, 90);
    if (!item.titleIsCustom && (!clean || !isWorkTitle(clean))) continue;
    return item.titleIsCustom && !isCodeJunkTitle(raw)
      ? raw.replace(/\s+/g, ' ').slice(0, 90) : officialPtTitle(clean);
  }
  return '';
}

export function episodeDisplayTitle(item: EpisodeTitleParts): string {
  if (!item.episodeNumber) return workDisplayTitle(item);
  const series = cleanSeriesDisplayName(item);
  const season = item.seasonNumber && item.seasonNumber > 1
    ? ` T${item.seasonNumber}`
    : '';
  return series
    ? `${series}${season} episódio ${item.episodeNumber}`
    : `Episódio ${item.episodeNumber}`;
}

export function progressDisplayTitle(progress: EpisodeTitleParts): string {
  return progress.episodeNumber
    ? episodeDisplayTitle(progress)
    : workDisplayTitle(progress);
}
