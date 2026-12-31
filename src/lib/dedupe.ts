import { cleanSeriesName, normalizeSeriesKey, parseCleanMediaTitle } from '../../shared/titleParser';
import type { VideoItem, VideoSourceOption } from '../../shared/types';

function scoreOption(v: VideoItem): number {
  let score = 0;
  if (v.posterUrl) score += 500;
  if (v.duration > 60) score += 200;
  if (v.source === 'telegram') score += 50;
  if (v.sizeBytes > 0) score += Math.min(100, Math.round(v.sizeBytes / (50 * 1024 * 1024)));
  return score;
}

export function normalizeMediaKey(title: string, year = ''): string {
  const parsed = parseCleanMediaTitle(title);
  const y = year || parsed.year;
  return `${parsed.cleanTitle
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}${y ? `_${y}` : ''}`.slice(0, 120) || 'video';
}

export function groupDuplicateVideos(items: VideoItem[]): VideoItem[] {
  const groups = new Map<string, VideoItem[]>();

  for (const item of items) {
    // Drive: cada arquivo e um video; titulo generico igual nao pode
    // agrupar arquivos diferentes num card so. Episodios distintos tambem.
    const key = item.source === 'drive'
      ? `drive:${item.videoKey}`
      : `${normalizeMediaKey(item.rawTitle || item.title, item.year)}${item.episodeNumber ? `:s${item.seasonNumber || 1}e${item.episodeNumber}` : ''}`;
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  }

  const output: VideoItem[] = [];
  for (const [, list] of groups) {
    const sorted = [...list].sort((a, b) => scoreOption(b) - scoreOption(a));
    const primary = sorted[0];

    // Deduplicate identical channel entries while keeping all unique channels as switchable alternatives
    const seenChannels = new Set<string>();
    const alternatives: VideoSourceOption[] = [];
    for (const v of sorted) {
      const chKey = `${v.channelId}:${v.videoKey}`;
      if (seenChannels.has(chKey)) continue;
      seenChannels.add(chKey);
      alternatives.push({
        videoKey: v.videoKey,
        source: v.source,
        channelId: v.channelId,
        channelName: v.channelName,
        channelPhotoUrl: v.channelPhotoUrl,
        posterUrl: v.posterUrl || primary.posterUrl,
        streamUrl: v.streamUrl,
        duration: v.duration || primary.duration,
        sizeBytes: v.sizeBytes,
        telegramKind: v.telegramKind,
        audioType: v.audioType,
      });
    }

    const bestPoster = primary.posterUrl || sorted.find((s) => s.posterUrl)?.posterUrl || '';
    const bestDuration = primary.duration || sorted.find((s) => s.duration > 0)?.duration || 0;

    output.push({
      ...primary,
      posterUrl: bestPoster,
      duration: bestDuration,
      alternatives,
    });
  }

  return groupSeriesVideos(output);
}

export function episodeLabel(v: VideoItem): string {
  if (v.episodeNumber) {
    return v.seasonNumber && v.seasonNumber > 1
      ? `T${v.seasonNumber} · Episódio ${v.episodeNumber}`
      : `Episódio ${v.episodeNumber}`;
  }
  return v.title;
}

// Identidade da serie pelo nome limpo: pasta "Show Dublado Temporada 1" e
// "Show Temporada 2" sao a mesma serie, venham da pasta/canal que vierem.
export function canonicalSeriesTitle(item: VideoItem): string {
  const raw = item.folderName || item.seriesTitle || item.title || '';
  return cleanSeriesName(raw).title || raw.trim();
}

export function canonicalSeriesKey(item: VideoItem): string {
  return normalizeSeriesKey(canonicalSeriesTitle(item));
}

function normalizeSeriesItem(item: VideoItem): VideoItem {
  if (!item.episodeNumber && !item.folderName && !item.seriesTitle) return item;
  const clean = cleanSeriesName(item.folderName || item.seriesTitle || item.title || '');
  if (clean.title.length < 2) return item;
  return {
    ...item,
    // Arquivo "01.mp4" numa pasta de serie: card mostra o nome da serie.
    title: item.folderName && /^\d+$/.test(item.title.trim()) ? clean.title : item.title,
    seriesTitle: clean.title,
    seriesKey: normalizeSeriesKey(clean.title),
    folderName: item.folderName ? clean.title : item.folderName,
    year: item.year || clean.year,
    audioType: item.audioType || clean.audioType,
    seasonNumber: item.seasonNumber || clean.seasonNumber,
  };
}

function sortEpisodes(items: VideoItem[]): VideoItem[] {
  return [...items].sort((a, b) => {
    const sa = a.seasonNumber || 1;
    const sb = b.seasonNumber || 1;
    if (sa !== sb) return sa - sb;
    const ea = a.episodeNumber || 0;
    const eb = b.episodeNumber || 0;
    if (ea !== eb) return ea - eb;
    return (a.date || 0) - (b.date || 0);
  });
}

// Mesmo episodio em pastas/canais diferentes vira um episodio so, com as
// outras copias como fontes alternativas no player.
function dedupeEpisodes(items: VideoItem[]): VideoItem[] {
  const byEpisode = new Map<string, VideoItem[]>();
  for (const item of items) {
    const key = `${item.seasonNumber || 1}x${item.episodeNumber || item.videoKey}`;
    const list = byEpisode.get(key) || [];
    list.push(item);
    byEpisode.set(key, list);
  }
  const out: VideoItem[] = [];
  for (const list of byEpisode.values()) {
    const sorted = [...list].sort((a, b) => scoreOption(b) - scoreOption(a));
    const primary = sorted[0];
    if (sorted.length === 1) { out.push(primary); continue; }
    const seen = new Set<string>();
    const alternatives: VideoSourceOption[] = [];
    for (const v of sorted) {
      for (const alt of v.alternatives || []) {
        if (seen.has(alt.videoKey)) continue;
        seen.add(alt.videoKey);
        alternatives.push(alt);
      }
      if (!seen.has(v.videoKey)) {
        seen.add(v.videoKey);
        alternatives.push({
          videoKey: v.videoKey, source: v.source, channelId: v.channelId,
          channelName: v.channelName, channelPhotoUrl: v.channelPhotoUrl,
          posterUrl: v.posterUrl || primary.posterUrl, streamUrl: v.streamUrl,
          duration: v.duration || primary.duration, sizeBytes: v.sizeBytes,
          telegramKind: v.telegramKind, audioType: v.audioType,
        });
      }
    }
    out.push({
      ...primary,
      posterUrl: primary.posterUrl || sorted.find((v) => v.posterUrl)?.posterUrl || '',
      duration: primary.duration || sorted.find((v) => v.duration > 0)?.duration || 0,
      alternatives,
    });
  }
  return sortEpisodes(out);
}

// Serie vira um card so na home e nos resultados: episodios (13x1, 13x2...),
// pastas do Drive por temporada e copias em canais diferentes agrupam pelo
// nome limpo da serie. Tocar no card abre a lista de episodios ordenados.
export function groupSeriesVideos(items: VideoItem[]): VideoItem[] {
  interface SeriesGroup { key: string; year: string; index: number; items: VideoItem[] }
  const groups: SeriesGroup[] = [];
  const placed: Array<{ index: number; item: VideoItem }> = [];

  const addCandidate = (rawItem: VideoItem, index: number) => {
    const item = normalizeSeriesItem(rawItem);
    const title = canonicalSeriesTitle(item);
    const key = normalizeSeriesKey(title);
    if (!key || title.length < 2 || (!item.episodeNumber && !item.folderName)) {
      placed.push({ index, item });
      return;
    }
    // Mesmo nome com anos diferentes sao series diferentes (remake); ano
    // faltando numa pasta nao separa a serie.
    let group = groups.find((g) => g.key === key && (!g.year || !item.year || g.year === item.year));
    if (!group) {
      group = { key, year: item.year || '', index, items: [] };
      groups.push(group);
    }
    if (!group.year && item.year) group.year = item.year;
    group.items.push(item);
  };

  items.forEach((item, index) => {
    if (item.episodes?.length) {
      // Card ja agrupado (snapshot/temporada separada): achata e reagrupa
      // com as outras temporadas da mesma serie.
      item.episodes.forEach((episode) => addCandidate(episode, index));
      return;
    }
    addCandidate(item, index);
  });

  for (const group of groups) {
    // Episodio sem numero (pasta antiga) ganha numero pela ordem da temporada.
    const sorted = sortEpisodes(group.items);
    const nextBySeason = new Map<number, number>();
    for (const ep of sorted) {
      const season = ep.seasonNumber || 1;
      if (ep.episodeNumber) {
        nextBySeason.set(season, Math.max(nextBySeason.get(season) || 0, ep.episodeNumber));
      }
    }
    const numbered = sorted.map((ep) => {
      if (ep.episodeNumber) return ep;
      const season = ep.seasonNumber || 1;
      const next = (nextBySeason.get(season) || 0) + 1;
      nextBySeason.set(season, next);
      return { ...ep, seasonNumber: season, episodeNumber: next };
    });
    const episodes = dedupeEpisodes(numbered);
    if (episodes.length < 2) {
      episodes.forEach((item) => placed.push({ index: group.index, item }));
      continue;
    }
    const first = episodes[0];
    const title = canonicalSeriesTitle(first);
    placed.push({
      index: group.index,
      item: {
        ...first,
        title,
        rawTitle: title,
        seriesTitle: title,
        seriesKey: group.key,
        folderName: episodes.some((e) => e.folderName) ? title : first.folderName,
        year: group.year || first.year,
        audioType: first.audioType || episodes.find((e) => e.audioType)?.audioType,
        posterUrl: episodes.find((e) => e.posterUrl)?.posterUrl || first.posterUrl,
        duration: 0,
        episodeNumber: undefined,
        seasonNumber: undefined,
        episodes,
      },
    });
  }

  return placed.sort((a, b) => a.index - b.index).map((p) => p.item);
}
