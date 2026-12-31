import { parseCleanMediaTitle } from '../../shared/titleParser';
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

// Serie vira um card so: episodios (13x1, 13x2...) ou pasta do Drive com
// nome da serie agrupam, ordenados. Tocar no card abre a lista de episodios.
export function groupSeriesVideos(items: VideoItem[]): VideoItem[] {
  const groups = new Map<string, VideoItem[]>();
  const singles: Array<{ index: number; item: VideoItem }> = [];
  const firstIndex = new Map<string, number>();

  items.forEach((item, index) => {
    if (item.episodes?.length) { singles.push({ index, item }); return; }
    const key = item.seriesKey && item.episodeNumber
      ? `${item.channelId}:${item.seriesKey}`
      : '';
    if (!key) { singles.push({ index, item }); return; }
    if (!firstIndex.has(key)) firstIndex.set(key, index);
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  });

  const placed: Array<{ index: number; item: VideoItem }> = [...singles];
  for (const [key, list] of groups) {
    const episodes = sortEpisodes(list);
    const distinct = new Set(episodes.map((e) => `${e.seasonNumber || 1}x${e.episodeNumber}`));
    if (episodes.length < 2 || distinct.size < 2) {
      episodes.forEach((item) => placed.push({ index: firstIndex.get(key) || 0, item }));
      continue;
    }
    const first = episodes[0];
    const poster = episodes.find((e) => e.posterUrl)?.posterUrl || first.posterUrl;
    const title = first.folderName || first.seriesTitle || first.title;
    placed.push({
      index: firstIndex.get(key) || 0,
      item: {
        ...first,
        title,
        rawTitle: title,
        posterUrl: poster,
        duration: 0,
        episodeNumber: undefined,
        seasonNumber: undefined,
        episodes,
      },
    });
  }

  return placed.sort((a, b) => a.index - b.index).map((p) => p.item);
}
