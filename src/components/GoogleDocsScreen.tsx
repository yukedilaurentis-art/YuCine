import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FilePlus2,
  FileText,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  GoogleWorkspaceAuthError,
  connectGoogleWorkspace,
  disconnectGoogleWorkspace,
  createGoogleDoc,
  getGoogleAccessToken,
  getGoogleDoc,
  listDriveFiles,
  replaceGoogleDocText,
  subscribeGoogleAccessToken,
  syncGoogleTokenToServer,
  trashDriveFile,
  type DriveFileEntry,
  type ParsedGoogleDoc,
  type ParsedGoogleDocLink,
} from '../lib/googleWorkspace';
import { refreshMediaToken } from '../lib/api';
import { GoogleConnectCard, WorkspaceConfirmModal } from './GoogleWorkspaceUI';
import { YuCineLogo } from './YuCineLogo';

interface GoogleDocsScreenProps {
  onBack: () => void;
  onImportLinksAsSource?: (title: string, docUrl: string, links: ParsedGoogleDocLink[]) => Promise<void> | void;
}

export const GoogleDocsScreen: React.FC<GoogleDocsScreenProps> = ({
  onBack,
  onImportLinksAsSource,
}) => {
  const [token, setToken] = useState<string | null>(() => getGoogleAccessToken());
  const [connecting, setConnecting] = useState(false);
  const [authError, setAuthError] = useState('');

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [docs, setDocs] = useState<DriveFileEntry[]>([]);
  const [nextPageToken, setNextPageToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const [activeDoc, setActiveDoc] = useState<ParsedGoogleDoc | null>(null);
  const [activeDocMeta, setActiveDocMeta] = useState<DriveFileEntry | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);

  const [editMode, setEditMode] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [creating, setCreating] = useState(false);

  const [trashTarget, setTrashTarget] = useState<DriveFileEntry | null>(null);
  const [trashing, setTrashing] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => subscribeGoogleAccessToken(setToken), []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadDocs = useCallback(async (reset: boolean, pageToken?: string) => {
    if (!getGoogleAccessToken()) return;
    if (reset) setLoading(true);
    else setLoadingMore(true);
    setError('');
    try {
      const result = await listDriveFiles({
        filter: 'docs',
        query: debouncedQuery || undefined,
        pageToken: reset ? undefined : pageToken,
        pageSize: 50,
      });
      setDocs((prev) => {
        if (reset) return result.files;
        const seen = new Set(prev.map((d) => d.id));
        return [...prev, ...result.files.filter((d) => !seen.has(d.id))];
      });
      setNextPageToken(result.nextPageToken);
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) {
        setAuthError(err.message);
        setDocs([]);
        setNextPageToken('');
      } else {
        setError(err instanceof Error ? err.message : 'Não foi possível carregar os documentos.');
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [debouncedQuery]);

  useEffect(() => {
    if (!token) return;
    void loadDocs(true);
  }, [loadDocs, token]);

  const handleConnect = async () => {
    setConnecting(true);
    setAuthError('');
    setError('');
    try {
      const { accessToken } = await connectGoogleWorkspace();
      setToken(accessToken);
      await syncGoogleTokenToServer(accessToken);
      void refreshMediaToken(true, true);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Conexão cancelada. Toque no botão para tentar novamente.');
      } else {
        setAuthError('Não foi possível conectar ao Google Docs. Permita pop-ups e tente novamente.');
      }
    } finally {
      setConnecting(false);
    }
  };

  const openDocument = async (file: DriveFileEntry) => {
    setLoadingDoc(true);
    setError('');
    setStatusMsg('');
    setEditMode(false);
    setActiveDocMeta(file);
    try {
      const parsed = await getGoogleDoc(file.id);
      setActiveDoc(parsed);
      setDraftText(parsed.plainText);
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) {
        setAuthError(err.message);
        setActiveDoc(null);
      } else {
        setError(err instanceof Error ? err.message : 'Não foi possível abrir o documento.');
      }
    } finally {
      setLoadingDoc(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const created = await createGoogleDoc(newTitle.trim(), newBody);
      setCreateOpen(false);
      setNewTitle('');
      setNewBody('');
      setStatusMsg(`Documento "${created.title}" criado.`);
      const meta: DriveFileEntry = {
        id: created.documentId,
        name: created.title,
        mimeType: 'application/vnd.google-apps.document',
        sizeBytes: 0,
        modifiedTime: new Date().toISOString(),
        webViewLink: `https://docs.google.com/document/d/${encodeURIComponent(created.documentId)}/edit`,
      };
      setDocs((prev) => [meta, ...prev.filter((d) => d.id !== meta.id)]);
      setActiveDocMeta(meta);
      setActiveDoc(created);
      setDraftText(created.plainText);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar o documento.');
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmSaveDoc = async () => {
    if (!activeDoc) return;
    setSavingDoc(true);
    setError('');
    try {
      await replaceGoogleDocText(activeDoc.documentId, draftText);
      const refreshed = await getGoogleDoc(activeDoc.documentId);
      setActiveDoc(refreshed);
      setDraftText(refreshed.plainText);
      setEditMode(false);
      setConfirmSaveOpen(false);
      setStatusMsg(`Documento "${refreshed.title}" salvo.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar o documento.');
      setConfirmSaveOpen(false);
    } finally {
      setSavingDoc(false);
    }
  };

  const handleConfirmTrash = async () => {
    if (!trashTarget) return;
    setTrashing(true);
    setError('');
    try {
      await trashDriveFile(trashTarget.id);
      setDocs((prev) => prev.filter((d) => d.id !== trashTarget.id));
      if (activeDoc?.documentId === trashTarget.id) {
        setActiveDoc(null);
        setActiveDocMeta(null);
        setEditMode(false);
      }
      setStatusMsg(`"${trashTarget.name}" foi movido para a lixeira.`);
      setTrashTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível mover para a lixeira.');
      setTrashTarget(null);
    } finally {
      setTrashing(false);
    }
  };

  const handleImportMediaLinks = async () => {
    if (!activeDoc || !onImportLinksAsSource || !activeDoc.mediaLinks.length) return;
    setImporting(true);
    setError('');
    try {
      const docUrl = activeDocMeta?.webViewLink
        || `https://docs.google.com/document/d/${encodeURIComponent(activeDoc.documentId)}/edit`;
      await onImportLinksAsSource(activeDoc.title, docUrl, activeDoc.mediaLinks);
      setStatusMsg(
        `${activeDoc.mediaLinks.length} ${activeDoc.mediaLinks.length === 1 ? 'link importado' : 'links importados'} para suas Fontes.`
      );
    } catch {
      setError('Não foi possível importar os links agora.');
    } finally {
      setImporting(false);
    }
  };

  const handleHeaderBack = () => {
    if (activeDoc) {
      setActiveDoc(null);
      setActiveDocMeta(null);
      setEditMode(false);
      setError('');
    } else {
      onBack();
    }
  };

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto yc-bg-fixed pb-32 yc-slide-in">
      <header className="sticky top-0 z-20 border-b yc-divider bg-[var(--yc-bg)]/90 px-4 pb-2.5 yc-safe-header backdrop-blur-xl sm:px-7">
        <div className="mx-auto flex max-w-5xl items-center gap-2.5">
          <button
            type="button"
            aria-label="Voltar"
            onClick={handleHeaderBack}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <YuCineLogo size="md" />
          <h1 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold text-[var(--yc-text)]">
            {activeDoc ? activeDoc.title : 'Google Docs'}
          </h1>
          {token && !activeDoc && (
            <>
              <button
                type="button"
                aria-label="Novo documento"
                onClick={() => setCreateOpen(true)}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-3.5 text-[12.5px] font-semibold text-white"
              >
                <FilePlus2 className="h-4 w-4" />
                Novo
              </button>
              <button
                type="button"
                onClick={() => { void disconnectGoogleWorkspace().then(() => setToken(null)); }}
                className="flex h-9 shrink-0 items-center rounded-full yc-surface px-3 text-[12.5px] font-semibold text-[var(--yc-text)]"
              >
                Desconectar
              </button>
              <button
                type="button"
                aria-label="Atualizar"
                onClick={() => void loadDocs(true)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </>
          )}
          {token && activeDoc && (
            <>
              {editMode ? (
                <button
                  type="button"
                  onClick={() => setConfirmSaveOpen(true)}
                  className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-3.5 text-[12.5px] font-semibold text-white"
                >
                  <Save className="h-4 w-4" />
                  Salvar
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Editar documento"
                  onClick={() => {
                    setDraftText(activeDoc.plainText);
                    setEditMode(true);
                  }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-[var(--yc-text)]"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              )}
              {activeDocMeta && (
                <button
                  type="button"
                  aria-label="Mover para a lixeira"
                  onClick={() => setTrashTarget(activeDocMeta)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-surface text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4 sm:px-7">
        {!token ? (
          <GoogleConnectCard
            icon={<FileText className="h-6 w-6" />}
            title="Conectar Google Docs"
            description="Leia, crie e edite seus documentos do Google Docs e importe listas de links de filmes e séries direto para suas Fontes, com sua permissão."
            busy={connecting}
            error={authError}
            onConnect={() => void handleConnect()}
          />
        ) : loadingDoc ? (
          <div className="rounded-[26px] yc-glass-panel px-5 py-12 text-center">
            <Loader2 className="mx-auto h-7 w-7 animate-spin yc-muted" />
            <p className="mt-3 text-[14px] yc-muted">Abrindo documento…</p>
          </div>
        ) : activeDoc ? (
          <div className="space-y-4">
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

            {activeDoc.mediaLinks.length > 0 && onImportLinksAsSource && !editMode && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] yc-glass-panel px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl yc-icon-ring text-violet-400">
                    <Link2 className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-[var(--yc-text)]">
                      {activeDoc.mediaLinks.length}{' '}
                      {activeDoc.mediaLinks.length === 1 ? 'link de vídeo encontrado' : 'links de vídeo encontrados'}
                    </p>
                    <p className="text-[12px] yc-muted">Importe como uma única fonte interna no YuCine.</p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => void handleImportMediaLinks()}
                  className="flex h-10 shrink-0 items-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-4 text-[13px] font-semibold text-white disabled:opacity-60"
                >
                  {importing && <Loader2 className="h-4 w-4 animate-spin" />}
                  Importar para Fontes
                </button>
              </div>
            )}

            <div className="rounded-[26px] yc-glass-panel p-5">
              {editMode ? (
                <div className="space-y-3">
                  <textarea
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    rows={14}
                    placeholder="Escreva o conteúdo do documento…"
                    className="w-full rounded-2xl yc-surface p-4 text-[14.5px] leading-relaxed text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftText(activeDoc.plainText);
                        setEditMode(false);
                      }}
                      className="flex h-10 items-center rounded-full yc-surface px-4 text-[13.5px] font-medium text-[var(--yc-text)]"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmSaveOpen(true)}
                      className="flex h-10 items-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-5 text-[13.5px] font-semibold text-white"
                    >
                      <Save className="h-4 w-4" />
                      Salvar alterações
                    </button>
                  </div>
                </div>
              ) : (
                <div className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-[var(--yc-text)] select-text">
                  {activeDoc.plainText || (
                    <span className="yc-muted">Este documento está vazio.</span>
                  )}
                </div>
              )}
            </div>

            {activeDoc.links.length > 0 && !editMode && (
              <section className="space-y-2.5">
                <h2 className="font-display text-[15px] font-semibold text-[var(--yc-text)]">
                  Links no documento ({activeDoc.links.length})
                </h2>
                <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                  {activeDoc.links.map((link) => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 px-4 py-3 text-left transition hover:bg-white/[0.04]"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl yc-icon-ring text-[var(--yc-text)]">
                        <Link2 className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-semibold text-[var(--yc-text)]">
                          {link.label}
                        </span>
                        <span className="block truncate text-[11.5px] yc-muted">{link.url}</span>
                      </span>
                      <ExternalLink className="h-4 w-4 shrink-0 yc-muted" />
                    </a>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 yc-muted" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar no seu Google Docs"
                className="h-11 w-full rounded-full yc-surface pl-11 pr-4 text-[14.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
              />
            </label>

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
              <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-4 py-3.5 animate-pulse">
                    <div className="h-10 w-10 rounded-xl bg-white/10" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-2/3 rounded bg-white/10" />
                      <div className="h-3 w-1/3 rounded bg-white/10" />
                    </div>
                  </div>
                ))}
              </div>
            ) : docs.length === 0 ? (
              <div className="rounded-[26px] yc-glass-panel px-5 py-12 text-center">
                <FileText className="mx-auto h-8 w-8 yc-muted" />
                <p className="mt-3 text-[15px] font-semibold text-[var(--yc-text)]">
                  {debouncedQuery ? 'Nenhum documento encontrado' : 'Você ainda não tem documentos'}
                </p>
                <p className="mt-1 text-[13px] yc-muted">
                  Toque em &ldquo;Novo&rdquo; para criar um documento ou guarde listas de links no Google Docs.
                </p>
              </div>
            ) : (
              <>
                <div className="overflow-hidden rounded-[24px] yc-glass-panel yc-divide-y">
                  {docs.map((doc) => {
                    const updatedLabel = doc.modifiedTime
                      ? new Date(doc.modifiedTime).toLocaleDateString('pt-BR', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })
                      : '';
                    return (
                      <div key={doc.id} className="flex items-center gap-1 px-2 py-1">
                        <button
                          type="button"
                          onClick={() => void openDocument(doc)}
                          className="flex min-w-0 flex-1 items-center gap-3 rounded-[18px] px-2 py-2.5 text-left transition hover:bg-white/[0.04]"
                        >
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl yc-icon-ring text-blue-400">
                            <FileText className="h-5 w-5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[14.5px] font-semibold text-[var(--yc-text)]">
                              {doc.name}
                            </span>
                            {updatedLabel && (
                              <span className="block truncate text-[12px] yc-muted">
                                Atualizado em {updatedLabel}
                              </span>
                            )}
                          </span>
                          <ChevronRight className="h-4 w-4 shrink-0 yc-muted" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Mover ${doc.name} para a lixeira`}
                          onClick={() => setTrashTarget(doc)}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full yc-muted hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {nextPageToken && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => void loadDocs(false, nextPageToken)}
                      className="flex h-11 items-center gap-2 rounded-full yc-surface px-6 text-[13.5px] font-semibold text-[var(--yc-text)] disabled:opacity-60"
                    >
                      {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                      Carregar mais
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </main>

      {createOpen && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/70 px-5 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            if (!creating) setCreateOpen(false);
          }}
        >
          <form
            onSubmit={handleCreateDoc}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[400px] space-y-3.5 rounded-[26px] yc-glass-panel p-5 text-[var(--yc-text)] shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-[17px] font-semibold">Novo documento</h2>
              <button
                type="button"
                aria-label="Fechar"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full yc-surface yc-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              required
              autoFocus
              maxLength={140}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Título do documento"
              className="h-11 w-full rounded-2xl yc-surface px-4 text-[14.5px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
            />
            <textarea
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              rows={5}
              placeholder="Texto ou links iniciais (opcional)"
              className="w-full rounded-2xl yc-surface p-3.5 text-[14px] text-[var(--yc-text)] placeholder:text-[var(--yc-text-muted)] focus:border-violet-500 focus:outline-none"
            />
            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                className="flex h-11 flex-1 items-center justify-center rounded-full yc-surface text-[14px] font-medium"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating || !newTitle.trim()}
                className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[14px] font-semibold text-white disabled:opacity-60"
              >
                {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                Criar
              </button>
            </div>
          </form>
        </div>
      )}

      <WorkspaceConfirmModal
        open={confirmSaveOpen}
        title="Atualizar documento?"
        description={
          activeDoc
            ? `Tem certeza que deseja substituir o conteúdo de "${activeDoc.title}" no Google Docs?`
            : ''
        }
        confirmLabel="Salvar"
        busy={savingDoc}
        onCancel={() => setConfirmSaveOpen(false)}
        onConfirm={() => void handleConfirmSaveDoc()}
      />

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
