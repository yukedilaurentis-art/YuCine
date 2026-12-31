import type { VideoItem } from '../../shared/types';

// Canal com título confuso/sem identificação não fica vazio: o que não
// casou com o catálogo aparece com o nome bruto legível e lápis para
// editar. A edição vale globalmente para quem segue o canal.
export function channelDisplayVideos(
  linkedVideos: VideoItem[],
  videos: VideoItem[],
  channelTitle?: string
): VideoItem[] {
  const represented = new Set<string>();
  for (const item of linkedVideos) {
    represented.add(item.videoKey);
    for (const episode of item.episodes || []) represented.add(episode.videoKey);
    for (const alt of item.alternatives || []) represented.add(alt.videoKey);
    if (item.linkedSource) {
      represented.add(item.linkedSource.videoKey);
      for (const episode of item.linkedSource.episodes || []) represented.add(episode.videoKey);
      for (const alt of item.linkedSource.alternatives || []) represented.add(alt.videoKey);
    }
  }
  const rawFallback = videos
    .filter((video) => !represented.has(video.videoKey))
    .map((video, index) => {
      const rawName = (video.rawTitle || video.title || '').trim();
      const readable = rawName && /[a-zà-ÿ0-9]/i.test(rawName)
        ? rawName.replace(/\s+/g, ' ').slice(0, 90)
        : `Vídeo ${index + 1}`;
      return { ...video, title: readable };
    });
  const shownLinked = linkedVideos.map((item) => {
    const rawName = (item.linkedSource?.rawTitle || item.rawTitle || '').trim();
    return (item.videoKey || '').includes('_fonte_') && rawName && /[a-zà-ÿ0-9]/i.test(rawName)
      && (item.title === item.channelName || item.title === channelTitle)
      ? { ...item, title: rawName.replace(/\s+/g, ' ').slice(0, 90) }
      : item;
  });
  return [...shownLinked, ...rawFallback];
}

