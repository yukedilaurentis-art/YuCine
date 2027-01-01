// Nome limpo de episódio para exibição. O nome bruto da fonte continua
// guardado por dentro para vincular, mas nunca aparece na tela: episódio
// é sempre "T1 EP1", "T2 EP3"... (S1 do nome da fonte é a temporada 1)
// e em Continuar assistindo é "Luzia T1 EP1". Sem nome aleatório, sem
// interrogação e sem sumir com a temporada 1.

import { looksPortuguese, officialPtTitle, registerPtTitleAlias } from './ptTitles.js';
import { cleanWorkTitle } from './titleParser.js';
import { isCodeJunkTitle, isWorkTitle } from './workFilter.js';

// Item com metadado PT (título brasileiro + original guardado) ensina o
// par para o resto do app: a cópia em inglês em outra tela/fileira
// passa a mostrar o mesmo título em português.
function learnPtPair(item: {
  title?: string; seriesTitle?: string; rawTitle?: string;
  posterSearchTitle?: string; titleLanguage?: string; titleIsCustom?: boolean;
}): void {
  if (item.titleIsCustom || item.titleLanguage !== 'pt') return;
  const pt = [item.title, item.seriesTitle]
    .map((value) => cleanWorkTitle(value || ''))
    .find((value) => value && looksPortuguese(value));
  if (!pt) return;
  for (const original of [item.rawTitle, item.posterSearchTitle, item.title, item.seriesTitle]) {
    const clean = cleanWorkTitle(original || '');
    if (clean && clean !== pt && !looksPortuguese(clean)) {
      registerPtTitleAlias(clean, pt);
      return;
    }
  }
}

export function workDisplayTitle(item: {
  title?: string; seriesTitle?: string; channelName?: string; titleIsCustom?: boolean;
  rawTitle?: string; folderName?: string; description?: string; episodeNumber?: number;
  source?: string; videoKey?: string; posterSearchTitle?: string; titleLanguage?: string;
}): string {
  learnPtPair(item);
  const raw = (item.seriesTitle && item.seriesTitle !== item.channelName && item.title === item.seriesTitle
    ? item.seriesTitle : item.title || item.seriesTitle || '').trim();
  if (item.titleIsCustom && raw && !isCodeJunkTitle(raw)) return raw;
  // Metadado PT salvo com o original no título e o brasileiro em outro
  // campo: mostra o brasileiro, nunca o original.
  if (item.titleLanguage === 'pt' && raw && !looksPortuguese(raw)) {
    const ptCandidate = [item.seriesTitle, item.rawTitle, item.posterSearchTitle]
      .map((value) => cleanWorkTitle(value || ''))
      .find((value) => value && isWorkTitle(value) && looksPortuguese(value));
    if (ptCandidate) return officialPtTitle(ptCandidate);
  }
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
  titleLanguage?: string;
}

export function cleanEpisodeLabel(seasonNumber?: number, episodeNumber?: number): string {
  if (episodeNumber === undefined || episodeNumber === null) return '';
  return `T${seasonNumber ?? 1} EP${episodeNumber}`;
}

function cleanSeriesDisplayName(item: EpisodeTitleParts): string {
  learnPtPair(item);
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
  if (item.episodeNumber === undefined || item.episodeNumber === null) return workDisplayTitle(item);
  const series = cleanSeriesDisplayName(item);
  const label = cleanEpisodeLabel(item.seasonNumber, item.episodeNumber);
  return series ? `${series} ${label}` : label;
}

export function progressDisplayTitle(progress: EpisodeTitleParts): string {
  return progress.episodeNumber !== undefined && progress.episodeNumber !== null
    ? episodeDisplayTitle(progress)
    : workDisplayTitle(progress);
}
