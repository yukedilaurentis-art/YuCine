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

  return output;
}
