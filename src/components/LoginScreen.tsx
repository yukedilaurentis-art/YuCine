import React, { useState } from 'react';
import { Eye, EyeOff, Mail, User as UserIcon, X } from 'lucide-react';
import loginBg from '../assets/images/yucine_login_bg_1798662221304.jpg';
import {
  loginAsGuest,
  loginWithIdentifier,
  resolveUsernameEmail,
  loginWithGoogle,
  registerWithEmail,
  resetPassword,
} from '../lib/firebase';
import { mapAuthError } from '../lib/format';
import { YuCineLogo } from './YuCineLogo';

interface LoginScreenProps {
  onSuccess?: () => void;
  onGuestFallback?: () => void;
}

type AuthModalMode = 'login' | 'register' | 'reset';

export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess, onGuestFallback }) => {
  const [busy, setBusy] = useState<'google' | 'email' | 'guest' | null>(null);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [mode, setMode] = useState<AuthModalMode>('login');
  const [legalTab, setLegalTab] = useState<'privacy' | 'terms' | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  const handleGoogle = async () => {
    setBusy('google');
    setError('');
    try {
      await loginWithGoogle();
      onSuccess?.();
    } catch (e: unknown) {
      const code = (e as { code?: string })?.code;
      setError(mapAuthError(code));
    } finally {
      setBusy(null);
    }
  };

  const handleGuest = async () => {
    setBusy('guest');
    setError('');
    try {
      await loginAsGuest();
      onSuccess?.();
    } catch {
      if (onGuestFallback) {
        onGuestFallback();
      } else {
        setError('Não foi possível entrar. Tente novamente.');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('email');
    setError('');
    setNotice('');
    try {
      if (mode === 'login') {
        await loginWithIdentifier(email, password);
        onSuccess?.();
      } else if (mode === 'register') {
        await registerWithEmail(name, email, password);
        onSuccess?.();
      } else {
        const resetEmail = email.includes('@') && !email.trim().startsWith('@') ? email : await resolveUsernameEmail(email);
        if (!resetEmail) throw Object.assign(new Error('not-found'), { code: 'auth/invalid-credential' });
        await resetPassword(resetEmail);
        setNotice('Link de recuperação enviado para seu e-mail.');
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      setError(mapAuthError(code));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-[#050a18] text-white select-none">
      {/* Clean cat home cinema background transitioning smoothly to deep OLED blue */}
      <img
        src={loginBg}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 h-full w-full object-cover object-top"
      />
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'linear-gradient(180deg, rgba(5,10,24,0.08) 0%, rgba(5,10,24,0.22) 38%, rgba(5,10,24,0.88) 62%, #050a18 82%)',
        }}
      />

      {/* Strong background blur overlay when email/legal modal is open */}
      <div
        className={`relative z-10 flex h-full w-full flex-col items-center justify-end px-7 pt-safe pb-safe transition-all duration-300 ${
          showEmailModal || legalTab ? 'blur-xl scale-[1.01] pointer-events-none' : ''
        }`}
      >
        <div className="flex w-full max-w-[360px] flex-col items-center pb-8 sm:pb-12">
          {/* Logo + Name (no subtitle) */}
          <div className="mb-10 flex flex-col items-center gap-3.5">
            <YuCineLogo size="xl" showWordmark={false} wordmarkTone="light" />
            <span className="font-display text-[40px] font-bold leading-none tracking-tight">
              <span className="text-white">Yu</span>
              <span className="bg-gradient-to-r from-blue-400 via-indigo-400 to-violet-500 bg-clip-text text-transparent">
                Cine
              </span>
            </span>
          </div>

          {error && !showEmailModal && (
            <p className="mb-3 text-center text-[13px] font-medium text-rose-300">{error}</p>
          )}

          {/* 3 Rounded Frosted Glass Buttons in Exact Requested Order */}
          <div className="flex w-full flex-col gap-3.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleGoogle}
              className="yc-login-btn-glass flex h-[54px] w-full items-center justify-center gap-3 rounded-full text-[15px] font-semibold text-white transition hover:bg-white/15 disabled:opacity-60 whitespace-nowrap"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.5 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.83z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.94-2.91l-3.88-3c-1.08.72-2.45 1.16-4.06 1.16-3.13 0-5.78-2.11-6.73-4.96H1.27v3.09A12 12 0 0 0 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.27 14.29A7.2 7.2 0 0 1 4.9 12c0-.8.14-1.57.37-2.29V6.62H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.38l4-3.09z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.62l4 3.09C6.22 6.86 8.87 4.75 12 4.75z"
                />
              </svg>
              <span>{busy === 'google' ? 'Entrando...' : 'Continuar com o Google'}</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setMode('login');
                setError('');
                setNotice('');
                setShowEmailModal(true);
              }}
              className="yc-login-btn-glass flex h-[54px] w-full items-center justify-center gap-3 rounded-full text-[15px] font-semibold text-white transition hover:bg-white/15 disabled:opacity-60 whitespace-nowrap"
            >
              <Mail className="h-[19px] w-[19px] text-white/90" />
              <span>Continuar com e-mail ou usuário</span>
            </button>

            <button
              type="button"
              disabled={busy !== null}
              onClick={handleGuest}
              className="yc-login-btn-glass flex h-[54px] w-full items-center justify-center gap-3 rounded-full text-[15px] font-semibold text-white/90 transition hover:bg-white/15 disabled:opacity-60 whitespace-nowrap"
            >
              <UserIcon className="h-[19px] w-[19px] text-white/80" />
              <span>{busy === 'guest' ? 'Entrando...' : 'Entrar como convidado'}</span>
            </button>
          </div>

          {/* Legal footer links */}
          <div className="mt-7 flex items-center gap-3 text-[12px] text-blue-100/65">
            <button
              type="button"
              onClick={() => setLegalTab('privacy')}
              className="hover:text-white transition whitespace-nowrap"
            >
              Política de privacidade
            </button>
            <span aria-hidden="true">|</span>
            <button
              type="button"
              onClick={() => setLegalTab('terms')}
              className="hover:text-white transition whitespace-nowrap"
            >
              Termos de uso
            </button>
          </div>
        </div>
      </div>

      {/* Heavy Frosted Glass Email Auth Panel (centered, non-scrollable viewport) */}
      {showEmailModal && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center px-5"
          style={{
            backgroundColor: 'rgba(3, 6, 16, 0.78)',
            backdropFilter: 'blur(36px)',
            WebkitBackdropFilter: 'blur(36px)',
          }}
        >
          <div
            className="w-full max-w-[356px] rounded-[28px] p-6 text-white yc-fade-up"
            style={{
              backgroundColor: 'rgba(10, 16, 36, 0.90)',
              border: '1px solid rgba(176, 194, 255, 0.22)',
              backdropFilter: 'blur(42px) saturate(180%)',
              WebkitBackdropFilter: 'blur(42px) saturate(180%)',
              boxShadow: '0 28px 80px rgba(0,0,0,0.65)',
            }}
          >
            <div className="mb-5 flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold text-white">
                {mode === 'login' ? 'Entrar' : mode === 'register' ? 'Criar conta' : 'Recuperar senha'}
              </h2>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setShowEmailModal(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/80 hover:bg-white/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleEmailSubmit} className="flex flex-col gap-3">
              {mode === 'register' && (
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Nome"
                  autoComplete="name"
                  className="h-12 w-full rounded-2xl bg-white/8 px-4 text-[15px] text-white placeholder:text-white/45 border border-white/12 focus:outline-none focus:border-violet-400"
                />
              )}

              <input
                type={mode === 'register' ? 'email' : 'text'}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={mode === 'register' ? 'E-mail' : 'E-mail ou nome de usuário'}
                autoComplete={mode === 'register' ? 'email' : 'username'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="h-12 w-full rounded-2xl bg-white/8 px-4 text-[15px] text-white placeholder:text-white/45 border border-white/12 focus:outline-none focus:border-violet-400"
              />

              {mode !== 'reset' && (
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Senha"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    className="h-12 w-full rounded-2xl bg-white/8 pl-4 pr-11 text-[15px] text-white placeholder:text-white/45 border border-white/12 focus:outline-none focus:border-violet-400"
                  />
                  <button
                    type="button"
                    aria-label={showPass ? 'Ocultar senha' : 'Mostrar senha'}
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center text-white/60 hover:text-white"
                  >
                    {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              )}

              {error && <p className="text-[13px] text-rose-300">{error}</p>}
              {notice && <p className="text-[13px] text-emerald-300">{notice}</p>}

              <button
                type="submit"
                disabled={busy === 'email'}
                className="mt-1 h-12 w-full rounded-full bg-gradient-to-r from-blue-600 to-violet-600 text-[15px] font-semibold text-white shadow-lg shadow-violet-900/40 transition active:scale-[0.985] disabled:opacity-60"
              >
                {busy === 'email'
                  ? 'Aguarde...'
                  : mode === 'login'
                    ? 'Entrar'
                    : mode === 'register'
                      ? 'Criar conta'
                      : 'Enviar link'}
              </button>
            </form>

            <div className="mt-4 flex flex-col items-center gap-2 text-[13px] text-blue-100/75">
              {mode === 'login' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setError('');
                      setNotice('');
                    }}
                    className="hover:text-white"
                  >
                    Esqueci minha senha
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError('');
                      setNotice('');
                    }}
                    className="font-medium text-violet-300 hover:text-violet-200"
                  >
                    Criar conta
                  </button>
                </>
              )}
              {mode !== 'login' && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                    setNotice('');
                  }}
                  className="font-medium text-violet-300 hover:text-violet-200"
                >
                  Voltar para entrar
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Compact Legal Modal */}
      {legalTab && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center px-5"
          style={{
            backgroundColor: 'rgba(3, 6, 16, 0.78)',
            backdropFilter: 'blur(36px)',
            WebkitBackdropFilter: 'blur(36px)',
          }}
        >
          <div className="yc-glass-panel w-full max-w-[356px] rounded-[26px] p-6 text-white">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">
                {legalTab === 'privacy' ? 'Política de privacidade' : 'Termos de uso'}
              </h2>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setLegalTab(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/80 hover:bg-white/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[13.5px] leading-relaxed text-white/80">
              {legalTab === 'privacy'
                ? 'Sua conta sincroniza favoritos, listas, avaliações, histórico e preferências. Quando você conecta o Telegram, a chave de sessão fica criptografada no servidor (AES-256-GCM) e nunca é exibida ou enviada em texto legível ao navegador.'
                : 'O YuCine reproduz exclusivamente os canais do Telegram que a própria pessoa segue e acervos em domínio público ou licença livre. Ao desconectar o Telegram, a chave armazenada é removida imediatamente.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
