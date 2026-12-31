// Nome limpo de episódio para exibição. O nome bruto da fonte continua
// guardado por dentro para vincular, mas nunca aparece na tela: episódio
// é "Episódio 1", "Episódio 2"... e em Continuar assistindo é
// "Luzia episódio 1". Sem nome aleatório, sem interrogação.

import { officialPtTitle } from './ptTitles.js';

export function workDisplayTitle(item: { title?: string; seriesTitle?: string; channelName?: string; titleIsCustom?: boolean }): string {
  const raw = (item.seriesTitle && item.seriesTitle !== item.channelName && item.title === item.seriesTitle
    ? item.seriesTitle : item.title || item.seriesTitle || '').trim();
  return item.titleIsCustom ? raw : officialPtTitle(raw);
}

export interface EpisodeTitleParts {
  title?: string;
  seriesTitle?: string;
  channelName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  titleIsCustom?: boolean;
}

export function cleanEpisodeLabel(seasonNumber?: number, episodeNumber?: number): string {
  if (!episodeNumber) return '';
  return seasonNumber && seasonNumber > 1
    ? `T${seasonNumber} · Episódio ${episodeNumber}`
    : `Episódio ${episodeNumber}`;
}

function cleanSeriesDisplayName(item: EpisodeTitleParts): string {
  const raw = (item.seriesTitle && item.seriesTitle !== item.channelName
    ? item.seriesTitle
    : item.title || item.seriesTitle || '').trim();
  // Legenda só de episódio ("13x1", "Temporada 2 Ep 3", "?") não é nome.
  if (!raw || /^[?\s._\-–—:|,[\](){}0-9xX]+$/.test(raw)) return '';
  if (/^(?:temporada|season|series|temp|epis[oó]dio|episode|cap[ií]tulo|parte)\b/i.test(raw)
    && /\d/.test(raw) && raw.replace(/[^a-zà-ÿ]/gi, '').length <= 12) return '';
  const clean = raw.replace(/\s+/g, ' ').slice(0, 90);
  return item.titleIsCustom ? clean : officialPtTitle(clean);
}

export function episodeDisplayTitle(item: EpisodeTitleParts): string {
  if (!item.episodeNumber) return item.titleIsCustom ? (item.title || '').trim() : officialPtTitle(item.title || '');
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
    : progress.titleIsCustom ? (progress.title || '').trim() : officialPtTitle(progress.title || '');
}
