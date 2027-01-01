import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  Folder,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type { VideoItem } from '../../shared/types';
import { parseCleanMediaTitle } from '../../shared/titleParser';
import { needsTranscodeForIphone } from '../../shared/playbackFormat';
import {
  GoogleWorkspaceAuthError,
  connectGoogleWorkspace,
  disconnectGoogleWorkspace,
  getGoogleAccessToken,
  isDriveFolder,
  isDriveVideoFile,
  listDriveFiles,
  subscribeGoogleAccessToken,
  syncGoogleTokenToServer,
  trashDriveFile,
  type DriveFileEntry,
  type DriveListFilter,
} from '../lib/googleWorkspace';
import { refreshMediaToken } from '../lib/api';
import { formatDuration } from '../lib/format';
import { GoogleConnectCard, WorkspaceConfirmModal } from './GoogleWorkspaceUI';
import { YuCineLogo } from './YuCineLogo';

interface GoogleDriveScreenProps {
  onBack: () => void;
  onPlay: (video: VideoItem, queue?: VideoItem[]) => void;
}

interface Crumb {
  id: string;
  name: string;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${Math.round(mb)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const GoogleDriveScreen: React.FC<GoogleDriveScreenProps> = ({ onBack, onPlay }) => {
  const [token, setToken] = useState<string | null>(() => getGoogleAccessToken());
  const [mediaToken, setMediaToken] = useState<string>('');
  const [connecting, setConnecting] = useState(false);
  const [authError, setAuthError] = useState('');

  const [filter, setFilter] = useState<DriveListFilter>('videos');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [folderStack, setFolderStack] = useState<Crumb[]>([]);

  const [files, setFiles] = useState<DriveFileEntry[]>([]);
  const [nextPageToken, setNextPageToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const [trashTarget, setTrashTarget] = useState<DriveFileEntry | null>(null);
  const [trashing, setTrashing] = useState(false);

  useEffect(() => subscribeGoogleAccessToken(setToken), []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void (async () => {
      await syncGoogleTokenToServer(token);
      const mt = await refreshMediaToken();
      if (!cancelled && mt) setMediaToken(mt);
    })();
    return () => { cancelled = true; };
  }, [token]);

  const currentFolder = folderStack.at(-1);

  const loadFiles = useCallback(async (reset: boolean, pageToken?: string) => {
    if (!getGoogleAccessToken()) return;
    if (reset) setLoading(true);
    else setLoadingMore(true);
    setError('');
    try {
      const result = await listDriveFiles({
        folderId: currentFolder?.id,
        filter: currentFolder?.id ? 'all' : filter,
        query: debouncedQuery || undefined,
        pageToken: reset ? undefined : pageToken,
        pageSize: 50,
      });
      setFiles((prev) => {
        if (reset) return result.files;
        const seen = new Set(prev.map((f) => f.id));
        return [...prev, ...result.files.filter((f) => !seen.has(f.id))];
      });
      setNextPageToken(result.nextPageToken);
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) {
        setAuthError(err.message);
        setFiles([]);
        setNextPageToken('');
      } else {
        setError(err instanceof Error ? err.message : 'Não foi possível carregar os arquivos.');
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [currentFolder?.id, debouncedQuery, filter]);

  useEffect(() => {
    if (!token) return;
    void loadFiles(true);
  }, [loadFiles, token]);

  const handleConnect = async () => {
    setConnecting(true);
    setAuthError('');
    setError('');
    try {
      const { accessToken } = await connectGoogleWorkspace();
      setToken(accessToken);
      const mt = await refreshMediaToken(true, true);
      if (mt) setMediaToken(mt);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Conexão cancelada. Toque no botão para tentar novamente.');
      } else {
        setAuthError('Não foi possível conectar ao Google Drive. Permita pop-ups e tente novamente.');
      }
    } finally {
      setConnecting(false);
    }
  };

  const toVideoItem = useCallback((file: DriveFileEntry, mt: string): VideoItem => {
    const parsed = parseCleanMediaTitle(file.name, '', { explicitEpisodeOnly: true, ignoreContext: true });
    const useTranscode = needsTranscodeForIphone({ fileName: file.name, mimeType: file.mimeType });
    const encodedId = encodeURIComponent(file.id);
    const encodedMt = encodeURIComponent(mt);
    return {
      videoKey: `gdrive_oauth_${file.id}`,
      source: 'drive',
      title: parsed.displayTitle || file.name,
      rawTitle: file.name,
      channelId: 'google-drive-oauth',
      channelName: 'Google Drive',
      posterUrl: mt ? `/api/google-drive/poster/${encodedId}?mt=${encodedMt}` : '',
      streamUrl: `/api/google-drive/${useTranscode ? 'transcode' : 'stream'}/${encodedId}?mt=${encodedMt}`,
      duration: file.videoDurationMs ? Math.round(file.videoDurationMs / 1000) : 0,
      sizeBytes: file.sizeBytes || 0,
      year: parsed.year || '',
      mimeType: file.mimeType,
      seriesTitle: parsed.episodeNumber ? parsed.seriesTitle : undefined,
      seasonNumber: parsed.episodeNumber ? parsed.seasonNumber || 1 : undefined,
      episodeNumber: parsed.episodeNumber,
      episodeTitle: parsed.episodeTitle,
      audioType: parsed.audioType,
    };
  }, []);

  const videoQueue = useMemo(
    () => (mediaToken ? files.filter(isDriveVideoFile).map((f) => toVideoItem(f, mediaToken)) : []),
    [files, mediaToken, toVideoItem],
  );

  const handleOpenVideo = async (file: DriveFileEntry) => {
    let mt = mediaToken;
    if (!mt) {
      mt = (await refreshMediaToken(true, true)) || '';
      setMediaToken(mt);
    }
    if (!mt) {
      setError('Não foi possível iniciar a reprodução agora.');
      return;
    }
    await syncGoogleTokenToServer(getGoogleAccessToken());
    const item = toVideoItem(file, mt);
    const queue = videoQueue.length ? videoQueue : [item];
    onPlay(item, queue);
  };

  const handleConfirmTrash = async () => {
    if (!trashTarget) return;
    setTrashing(true);
    setError('');
    try {
      await trashDriveFile(trashTarget.id);
      setFiles((prev) => prev.filter((f) => f.id !== trashTarget.id));
      setStatusMsg(`"${trashTarget.name}" foi movido para a lixeira.`);
      setTrashTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível mover para a lixeira.');
      setTrashTarget(null);
    } finally {
      setTrashing(false);
    }
  };

  const folders = files.filter(isDriveFolder);
  const videos = files.filter(isDriveVideoFile);
  const others = files.filter((f) => !isDriveFolder(f) && !isDriveVideoFile(f));

  const filterChips: Array<{ id: DriveListFilter; label: string }> = [
    { id: 'videos', label: 'Vídeos' },
    { id: 'folders', label: 'Pastas' },
    { id: 'all', label: 'Todos' },
  ];

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto yc-bg-fixed pb-32 yc-slide-in">
      <header className="sticky top-0 z-20 border-b yc-divider bg-[var(--yc-bg)]/90 px-4 pb-2.5 yc-safe-header backdrop-blur-xl sm:px-7">
        <div className="mx-auto flex max-w-5xl items-center gap-2.5">
          <button
            type="button"
            aria-label="Voltar"
            onClick={() => {
              if (folderStack.length > 0 && !debouncedQuery) {
                setFolderStack((prev) => prev.slice(0, -1));
              } else {
                onBack();
              }
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <YuCineLogo size="md" />
          <h1 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold text-[var(--yc-text)]">
            Google Drive
          </h1>
          {token && (
            <button
              type="button"
              onClick={() => { void disconnectGoogleWorkspace().then(() => setToken(null)); }}
              className="flex h-9 shrink-0 items-center rounded-full yc-surface px-3 text-[12.5px] font-semibold text-[var(--yc-text)]"
            >
              Desconectar
            </button>
          )}
          {token && (
            <button
              type="button"
              aria-label="Atualizar"
              onClick={() => void loadFiles(true)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4 sm:px-7">
        {!token ? (
          <GoogleConnectCard
            icon={<HardDrive className="h-6 w-6" />}
            title="Conectar Google Drive"
            description="Acesse seus vídeos e pastas do Google Drive para reproduzir direto no player do YuCine e organizar seus arquivos com sua permissão."
            busy={connecting}
            error={authError}
            onConnect={() => void handleConnect()}
          />
        ) : (
          <div className="space-y-4">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar no seu Google Drive"
                className="h-11 w-full rounded-full yc-surface pl-11 pr-4 text-[14.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {!currentFolder && filterChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setFilter(chip.id)}
                    className={`h-9 rounded-full px-4 text-[13px] font-semibold transition ${
                      filter === chip.id
                        ? 'bg-gradient-to-r from-blue-600 to-violet-600 text-white'
                        : 'yc-surface text-[var(--yc-text)]'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
                {currentFolder && (
                  <nav className="flex flex-wrap items-center gap-1 text-[13px]" aria-label="Caminho da pasta">
                    <button
                      type="button"
                      onClick={() => setFolderStack([])}
                      className="font-semibold text-violet-400 hover:underline"
                    >
                      Meu Drive
                    </button>
                    {folderStack.map((crumb, idx) => (
                      <React.Fragment key={crumb.id}>
                        <ChevronRight className="h-3.5 w-3.5 yc-muted" />
                        <button
                          type="button"
                          onClick={() => setFolderStack((prev) => prev.slice(0, idx + 1))}
                          className={
                            idx === folderStack.length - 1
                              ? 'max-w-[180px] truncate font-semibold text-[var(--yc-text)]'
                              : 'max-w-[140px] truncate text-violet-400 hover:underline'
                          }
                        >
                          {crumb.name}
                        </button>
                      </React.Fragment>
                    ))}
                  </nav>
                )}
              </div>
            </div>

            {statusMsg && (
              <p className="px-1 text-[13px] text-emerald-400" role="status">
                {statusMsg}
              </p>
            )}
            {error && (
              <p className="px-1 text-[13px] text-rose-400" role="alert">
                {error}
              </p>
            )}

            {loading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="overflow-hidden rounded-[20px] yc-glass-panel p-2.5 animate-pulse">
                    <div className="aspect-video w-full rounded-[14px] bg-white/10" />
                    <div className="mt-2.5 h-3.5 w-3/4 rounded bg-white/10" />
                    <div className="mt-1.5 h-3 w-1/2 rounded bg-white/10" />
                  </div>
                ))}
              </div>
            ) : files.length === 0 ? (
              <div className="rounded-[26px] yc-glass-panel px-5 py-12 text-center">
                <HardDrive className="mx-auto h-8 w-8 yc-muted" />
                <p className="mt-3 text-[15px] font-semibold text-[var(--yc-text)]">
                  {debouncedQuery ? 'Nenhum arquivo encontrado com esse nome' : 'Nenhum arquivo aqui'}
                </p>
                <p className="mt-1 text-[13px] yc-muted">
                  {filter === 'videos' && !currentFolder
                    ? 'Envie vídeos para o seu Google Drive ou alterne para Pastas / Todos.'
                    : 'Tente buscar outro nome ou voltar para a raiz do Drive.'}
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {folders.length > 0 && (
                  <section className="space-y-2.5">
                    <h2 className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Pastas</h2>
                    <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                      {folders.map((folder) => (
                        <div key={folder.id} className="flex items-center gap-1 px-2 py-1">
                          <button
                            type="button"
                            onClick={() => {
                              setQuery('');
                              setFolderStack((prev) => [...prev, { id: folder.id, name: folder.name }]);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-3 rounded-[18px] px-2 py-2 text-left transition hover:bg-white/[0.04]"
                          >
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl yc-icon-ring text-amber-400">
                              <Folder className="h-5 w-5" />
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold text-[var(--yc-text)]">
                              {folder.name}
                            </span>
                            <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Mover ${folder.name} para a lixeira`}
                            onClick={() => setTrashTarget(folder)}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {videos.length > 0 && (
                  <section className="space-y-2.5">
                    <h2 className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Vídeos</h2>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                      {videos.map((video) => {
                        const clean = parseCleanMediaTitle(video.name, '', { explicitEpisodeOnly: true, ignoreContext: true });
                        const meta = [
                          video.videoDurationMs ? formatDuration(Math.round(video.videoDurationMs / 1000)) : '',
                          formatFileSize(video.sizeBytes),
                        ].filter(Boolean).join(' · ');
                        const thumbSrc = mediaToken
                          ? `/api/google-drive/poster/${encodeURIComponent(video.id)}?mt=${encodeURIComponent(mediaToken)}`
                          : '';
                        return (
                          <div key={video.id} className="group overflow-hidden rounded-[20px] yc-glass-panel p-2">
                            <button
                              type="button"
                              onClick={() => void handleOpenVideo(video)}
                              className="relative block aspect-video w-full overflow-hidden rounded-[14px] yc-surface"
                            >
                              {thumbSrc ? (
                                <img
                                  src={thumbSrc}
                                  alt={clean.displayTitle || video.name}
                                  loading="lazy"
                                  className="h-full w-full object-cover"
                                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                />
                              ) : null}
                              <span className="absolute inset-0 flex items-center justify-center bg-black/25 transition group-hover:bg-black/40">
                                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-black shadow-lg">
                                  <Play className="h-5 w-5 fill-current pl-0.5" />
                                </span>
                              </span>
                            </button>
                            <div className="mt-2 flex items-start gap-1.5 px-0.5">
                              <button
                                type="button"
                                onClick={() => void handleOpenVideo(video)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className="truncate text-[13.5px] font-semibold text-[var(--yc-text)]">
                                  {clean.displayTitle || video.name}
                                </p>
                                <p className="mt-0.5 truncate text-[11.5px] yc-muted">{meta || 'Vídeo'}</p>
                              </button>
                              <button
                                type="button"
                                aria-label={`Mover ${video.name} para a lixeira`}
                                onClick={() => setTrashTarget(video)}
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {others.length > 0 && (
                  <section className="space-y-2.5">
                    <h2 className="font-display text-[15px] font-semibold text-[var(--yc-text)]">Outros arquivos</h2>
                    <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                      {others.map((file) => (
                        <div key={file.id} className="flex items-center gap-2 px-3 py-2.5">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl yc-icon-ring yc-muted">
                            <Film className="h-4 w-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[14px] font-semibold text-[var(--yc-text)]">{file.name}</p>
                            <p className="truncate text-[11.5px] yc-muted">{formatFileSize(file.sizeBytes) || file.mimeType}</p>
                          </div>
                          {file.webViewLink && /^https:\/\//i.test(file.webViewLink) && (
                            <a
                              href={file.webViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Abrir ${file.name} no Google Drive`}
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
                            >
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          )}
                          <button
                            type="button"
                            aria-label={`Mover ${file.name} para a lixeira`}
                            onClick={() => setTrashTarget(file)}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {nextPageToken && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => void loadFiles(false, nextPageToken)}
                      className="flex h-11 items-center gap-2 rounded-full yc-surface px-6 text-[13.5px] font-semibold text-[var(--yc-text)] disabled:opacity-60"
                    >
                      {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                      Carregar mais
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      <WorkspaceConfirmModal
        open={Boolean(trashTarget)}
        title="Mover para a lixeira?"
        description={
          trashTarget
            ? `Tem certeza que deseja mover "${trashTarget.name}" para a lixeira do Google Drive?`
            : ''
        }
        confirmLabel="Mover"
        destructive
        busy={trashing}
        onCancel={() => setTrashTarget(null)}
        onConfirm={() => void handleConfirmTrash()}
      />
    </div>
  );
};
