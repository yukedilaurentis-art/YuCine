import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Info, Plus, Search } from 'lucide-react';
import type { VideoItem } from '../../shared/types';
import type { CatalogGenreRow } from '../lib/catalog';
import { sameWork } from '../lib/catalogLink';
import { VideoPoster } from './VideoPoster';

interface CinemaScreenProps {
  userName: string;
  userPhoto?: string;
  highlights: VideoItem[];
  nowPlaying: VideoItem[];
  upcoming: VideoItem[];
  releases: VideoItem[];
  trendingMovies: VideoItem[];
  trendingSeries: VideoItem[];
  popularMovies: VideoItem[];
  popularSeries: VideoItem[];
  newEpisodes: VideoItem[];
  genres: CatalogGenreRow[];
  favorites: VideoItem[];
  loading: boolean;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
  onToggleFavorite: (video: VideoItem) => void;
  onOpenSearch: () => void;
  onOpenProfile: () => void;
}

type CinemaTab = 'discover' | 'movies' | 'series' | 'soon';

function isSeries(item: VideoItem): boolean {
  return (item.kindOverride || item.catalogKind) === 'series';
}

function dedupe(items: VideoItem[]): VideoItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.catalogKind || ''}:${item.title.toLowerCase()}:${item.year}`;
    if (seen.has(item.videoKey) || seen.has(key)) return false;
    seen.add(item.videoKey);
    seen.add(key);
    return true;
  });
}

const Row: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-3">
    <div className="flex items-center justify-between px-4 sm:px-7">
      <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">{title}</h2>
      <ChevronRight className="h-5 w-5 text-[var(--yc-text-muted)]" />
    </div>
    <div className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 pb-1 snap-x snap-mandatory">
      {children}
    </div>
  </section>
);

const Card: React.FC<{
  item: VideoItem;
  queue: VideoItem[];
  rank?: number;
  onPlay: CinemaScreenProps['onPlay'];
}> = ({ item, queue, rank, onPlay }) => (
  <button
    type="button"
    onClick={() => onPlay(item, queue)}
    className={`${rank ? 'w-[176px] sm:w-[204px]' : 'w-[132px] sm:w-[156px]'} shrink-0 snap-start text-left`}
  >
    <div className="flex items-end gap-1">
      {rank ? (
        <span className="font-display text-[74px] font-black leading-[0.78] tracking-[-0.08em] text-transparent" style={{ WebkitTextStroke: '2px rgb(167 139 250)' }}>
          {rank}
        </span>
      ) : null}
      <div className="relative aspect-[3/4] min-w-0 flex-1 overflow-hidden rounded-[18px] border border-[var(--yc-border)] bg-black/20">
        <VideoPoster
          src={item.posterUrl}
          title={item.title}
          year={item.year}
          officialPosterOnly
          directPosterIsOfficial={item.source === 'catalog'}
          webPosterTitle={item.posterSearchTitle || item.title}
          aspect="poster"
          className="h-full w-full"
        />
        <span className={`absolute bottom-2 right-2 rounded-lg px-1.5 py-0.5 text-[10.5px] text-white backdrop-blur-md ${item.hasSource ? 'bg-[var(--yc-accent)] font-semibold' : 'bg-black/70'}`}>
          {item.hasSource ? 'Na sua fonte' : 'Sem fonte'}
        </span>
      </div>
    </div>
    <p className="yc-card-title text-[13.5px] font-semibold text-[var(--yc-text)]">{item.title}</p>
    <p className="mt-1 h-5 truncate text-[11.5px] yc-muted">
      {[item.year, item.rating ? `★ ${item.rating.toFixed(1).replace('.', ',')}` : '', item.genre].filter(Boolean).join(' · ')}
    </p>
  </button>
);

export const CinemaScreen: React.FC<CinemaScreenProps> = ({
  userName,
  userPhoto,
  highlights,
  nowPlaying,
  upcoming,
  releases,
  trendingMovies,
  trendingSeries,
  popularMovies,
  popularSeries,
  newEpisodes,
  genres,
  favorites,
  loading,
  onPlay,
  onToggleFavorite,
  onOpenSearch,
  onOpenProfile,
}) => {
  const [tab, setTab] = useState<CinemaTab>('discover');
  const [popularKind, setPopularKind] = useState<'movie' | 'series'>('movie');
  const [heroIndex, setHeroIndex] = useState(0);
  const [month, setMonth] = useState('');
  const touchX = useRef<number | null>(null);
  const firstName = userName.split(' ')[0] || 'você';

  const heroPool = useMemo(() => {
    const pool = tab === 'movies'
      ? [...nowPlaying, ...trendingMovies]
      : tab === 'series'
        ? [...trendingSeries, ...newEpisodes]
        : tab === 'soon'
          ? [...upcoming, ...highlights]
          : [...highlights, ...nowPlaying, ...trendingSeries, ...upcoming];
    return dedupe(pool).filter((item) => item.backdropUrl || item.posterUrl).slice(0, 8);
  }, [highlights, newEpisodes, nowPlaying, tab, trendingMovies, trendingSeries, upcoming]);
  const hero = heroPool[Math.min(heroIndex, Math.max(0, heroPool.length - 1))] || null;
  const heroFavorite = hero ? favorites.some((item) => sameWork(item, hero)) : false;

  useEffect(() => { setHeroIndex(0); }, [tab]);
  useEffect(() => {
    if (heroPool.length <= 1) return;
    const timer = window.setTimeout(() => setHeroIndex((index) => (index + 1) % heroPool.length), 6000);
    return () => window.clearTimeout(timer);
  }, [heroIndex, heroPool.length]);

  const monthGroups = useMemo(() => {
    const all = dedupe([...upcoming, ...nowPlaying, ...releases, ...trendingMovies, ...trendingSeries])
      .filter((item) => item.date)
      .sort((a, b) => (a.date || 0) - (b.date || 0));
    const groups = new Map<string, { label: string; items: VideoItem[] }>();
    for (const item of all) {
      const date = new Date((item.date || 0) * 1000);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const label = date.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
      const group = groups.get(key) || { label, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    return [...groups.entries()]
      .filter(([, group]) => group.items.length >= 2)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-8);
  }, [nowPlaying, releases, trendingMovies, trendingSeries, upcoming]);
  const selectedMonth = monthGroups.some(([key]) => key === month) ? month : monthGroups[monthGroups.length - 1]?.[0] || '';
  const monthItems = monthGroups.find(([key]) => key === selectedMonth)?.[1].items || [];
  const popular = popularKind === 'movie'
    ? dedupe([...trendingMovies, ...popularMovies]).slice(0, 12)
    : dedupe([...trendingSeries, ...popularSeries]).slice(0, 12);
  const collections = genres.filter((row) => row.items.length >= 6).slice(0, 8);

  const renderCards = (items: VideoItem[], limit = 16) => items.slice(0, limit).map((item) => (
    <Card key={item.videoKey} item={item} queue={items} onPlay={onPlay} />
  ));

  return (
    <div className="min-h-screen pb-36 bg-black">
      <section className="relative min-h-[650px] overflow-hidden bg-black sm:min-h-[710px]" aria-label="Cinema">
        {hero ? (
          <div
            className="absolute inset-0 touch-pan-y"
            onTouchStart={(event) => { touchX.current = event.touches[0]?.clientX ?? null; }}
            onTouchEnd={(event) => {
              const start = touchX.current;
              touchX.current = null;
              if (start === null || heroPool.length <= 1) return;
              const delta = (event.changedTouches[0]?.clientX ?? start) - start;
              if (Math.abs(delta) >= 42) {
                setHeroIndex((index) => (index + (delta < 0 ? 1 : -1) + heroPool.length) % heroPool.length);
              }
            }}
          >
            {hero.backdropUrl ? (
              <img src={hero.backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover object-center" />
            ) : (
              <VideoPoster src={hero.posterUrl} title={hero.title} year={hero.year} officialPosterOnly directPosterIsOfficial aspect="hero" priority className="absolute inset-0 h-full w-full" />
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black via-black/30 to-black/25" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/55 via-transparent to-transparent" />
          </div>
        ) : <div className="yc-skeleton absolute inset-0" />}

        <header className="relative z-10 flex items-end justify-between px-4 sm:px-7 pt-safe">
          <h1 className="pt-5 font-display text-[40px] font-bold leading-none tracking-tight text-white drop-shadow">Cinema</h1>
          <div className="flex items-center gap-2.5 pt-5">
            <button type="button" onClick={onOpenSearch} aria-label="Pesquisar" className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white backdrop-blur-xl">
              <Search className="h-[18px] w-[18px]" />
            </button>
            <button type="button" onClick={onOpenProfile} aria-label="Perfil" className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-white/20 bg-black/35 text-[14px] font-semibold text-white ring-2 ring-violet-500/80 ring-offset-2 ring-offset-black">
              {userPhoto ? <img src={userPhoto} alt={firstName} referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : <span>{firstName.slice(0, 1).toUpperCase()}</span>}
            </button>
          </div>
        </header>

        <div className="no-scrollbar relative z-10 flex gap-2.5 overflow-x-auto px-4 sm:px-7 py-4">
          {([
            ['discover', 'Descobrir'],
            ['movies', 'Filmes'],
            ['series', 'Séries'],
            ['soon', 'Em breve'],
          ] as Array<[CinemaTab, string]>).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)} aria-pressed={tab === id} className={`h-10 shrink-0 rounded-full px-5 text-[13.5px] font-semibold backdrop-blur-xl transition active:scale-95 ${tab === id ? 'border border-violet-300/70 bg-violet-500/45 text-white' : 'border border-white/20 bg-black/30 text-white'}`}>
              {label}
            </button>
          ))}
        </div>

        {hero && (
          <div className="absolute inset-x-0 bottom-0 z-10 px-4 pb-7 pr-16 sm:px-7 sm:pr-20">
            <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-violet-300">
              {tab === 'soon' ? 'Em breve' : isSeries(hero) ? 'Séries em alta' : 'Lançamentos'}
            </p>
            <h2 className="mt-1.5 line-clamp-2 max-w-[94%] font-display text-[40px] font-bold leading-[0.98] tracking-tight text-white drop-shadow sm:text-[56px]">{hero.title}</h2>
            <p className="mt-2.5 text-[12.5px] font-medium text-white/90">
              {[hero.year, isSeries(hero) ? 'Série' : 'Filme', hero.genre].filter(Boolean).join(' · ')}
            </p>
            <div className="mt-4 flex items-center gap-2.5">
              <button type="button" onClick={() => onPlay(hero, heroPool)} className="inline-flex h-11 items-center gap-2 rounded-full bg-gradient-to-r from-white to-violet-200 px-5 text-[14px] font-bold text-black shadow-lg shadow-black/40 transition active:scale-95">
                <Info className="h-4 w-4" /><span>Detalhes</span>
              </button>
              <button type="button" onClick={() => onToggleFavorite(hero)} aria-label={heroFavorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'} className="flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/35 text-white backdrop-blur-xl transition active:scale-95">
                {heroFavorite ? <Check className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
              </button>
            </div>
            {heroPool.length > 1 && (
              <div className="absolute bottom-8 right-5 flex items-center gap-1.5 sm:right-7">
                {heroPool.map((item, index) => (
                  <button key={item.videoKey} type="button" aria-label={`Destaque ${index + 1}`} onClick={() => setHeroIndex(index)} className={`h-1.5 rounded-full transition-all ${index === Math.min(heroIndex, heroPool.length - 1) ? 'w-6 bg-violet-400' : 'w-1.5 bg-white/45'}`} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="mx-auto max-w-6xl space-y-8 pt-7">
        {(tab === 'discover' || tab === 'movies') && nowPlaying.length > 0 && (
          <Row title="Nos cinemas">{renderCards(nowPlaying, 18)}</Row>
        )}

        {(tab === 'discover' || tab === 'soon') && monthGroups.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between px-4 sm:px-7">
              <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">Lançamentos</h2>
              <ChevronRight className="h-5 w-5 text-[var(--yc-text-muted)]" />
            </div>
            <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 sm:px-7">
              {monthGroups.map(([key, group]) => (
                <button key={key} type="button" onClick={() => setMonth(key)} aria-pressed={selectedMonth === key} className={`h-10 shrink-0 rounded-full px-4 text-[13px] font-semibold capitalize transition active:scale-95 ${selectedMonth === key ? 'bg-violet-500/35 border border-violet-400/70 text-white' : 'yc-surface text-[var(--yc-text)]'}`}>
                  {group.label}
                </button>
              ))}
            </div>
            <div className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 pb-1 snap-x snap-mandatory">
              {renderCards(monthItems, 24)}
            </div>
          </section>
        )}

        <section className="space-y-3">
          <div className="flex items-center justify-between px-4 sm:px-7">
            <h2 className="font-display text-[20px] font-semibold tracking-tight text-[var(--yc-text)]">Mais populares</h2>
            <ChevronRight className="h-5 w-5 text-[var(--yc-text-muted)]" />
          </div>
          <div className="px-4 sm:px-7">
            <div className="inline-flex rounded-full border border-[var(--yc-border)] bg-white/[0.04] p-1">
              {([['movie', 'Filmes'], ['series', 'Séries']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setPopularKind(id)} className={`h-8 rounded-full px-4 text-[13px] font-semibold transition ${popularKind === id ? 'bg-violet-500/40 text-white' : 'text-[var(--yc-text-muted)]'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="no-scrollbar flex items-start gap-3 overflow-x-auto px-4 sm:px-7 pb-1 snap-x snap-mandatory">
            {popular.map((item, index) => (
              <Card key={item.videoKey} item={item} queue={popular} rank={index + 1} onPlay={onPlay} />
            ))}
          </div>
        </section>

        {(tab === 'discover' || tab === 'series') && newEpisodes.length > 0 && (
          <Row title="Novos episódios">{renderCards(newEpisodes, 18)}</Row>
        )}
        {(tab === 'discover' || tab === 'movies') && trendingMovies.length > 0 && (
          <Row title="Filmes em alta">{renderCards(trendingMovies, 18)}</Row>
        )}
        {(tab === 'discover' || tab === 'series') && trendingSeries.length > 0 && (
          <Row title="Séries em alta">{renderCards(trendingSeries, 18)}</Row>
        )}
        {(tab === 'discover' || tab === 'soon') && upcoming.length > 0 && (
          <Row title="Em breve">{renderCards(upcoming, 18)}</Row>
        )}

        {collections.map((row) => (
          <Row key={row.id} title={row.title}>{renderCards(row.items, 16)}</Row>
        ))}

        {loading && !hero && (
          <Row title="Nos cinemas">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="w-[132px] shrink-0 space-y-2">
                <div className="yc-skeleton aspect-[3/4] w-full rounded-[18px]" />
                <div className="yc-skeleton h-9 w-full rounded" />
              </div>
            ))}
          </Row>
        )}
      </div>
    </div>
  );
};
