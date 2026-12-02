import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { ApiRequestError } from '../services/api';

const GOOGLE_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

type ScriptState = 'idle' | 'loading' | 'ready' | 'error';

let gisLoader: Promise<void> | null = null;

/** Carrega o script do Google Identity Services uma única vez. */
function loadGoogleIdentityServices(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Sem browser'));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gisLoader) return gisLoader;

  gisLoader = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GOOGLE_SCRIPT_SRC}"]`,
    );
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Falha ao carregar o Google')));
      return;
    }

    const script = document.createElement('script');
    script.src = GOOGLE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Falha ao carregar o Google'));
    document.head.appendChild(script);
  }).catch((error) => {
    gisLoader = null;
    throw error;
  });

  return gisLoader;
}

function friendlyLoginError(error: unknown): string {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'NOT_INVITED':
        return 'Este e-mail não foi convidado. Peça ao administrador da loja para liberar seu acesso.';
      case 'USER_INACTIVE':
        return 'Seu acesso está desativado. Fale com o administrador da loja.';
      case 'GOOGLE_NOT_CONFIGURED':
        return 'O login com Google ainda não foi configurado no servidor.';
      case 'INVALID_GOOGLE_TOKEN':
        return 'Não conseguimos validar sua conta Google. Tente entrar novamente.';
      case 'EMAIL_NOT_VERIFIED':
        return 'O e-mail da sua conta Google ainda não foi verificado.';
      case 'GOOGLE_ACCOUNT_CONFLICT':
        return 'Esta conta Google já está vinculada a outro usuário do CRM.';
      case 'ORIGIN_NOT_ALLOWED':
        return 'O endereço deste site não está autorizado no Google. Fale com o suporte.';
      default:
        return error.message;
    }
  }
  return 'Não foi possível concluir o login. Verifique sua conexão e tente novamente.';
}

export const LoginView: React.FC = () => {
  const { loginWithGoogle, sessionExpired } = useAuth();

  const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const buttonRef = useRef<HTMLDivElement>(null);

  const [scriptState, setScriptState] = useState<ScriptState>(clientId ? 'loading' : 'idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCredential = useCallback(
    async (response: GoogleCredentialResponse) => {
      if (!response.credential) {
        setError('O Google não devolveu um token de acesso. Tente novamente.');
        return;
      }

      setBusy(true);
      setError(null);

      try {
        await loginWithGoogle(response.credential);
      } catch (loginError) {
        setError(friendlyLoginError(loginError));
      } finally {
        setBusy(false);
      }
    },
    [loginWithGoogle],
  );

  // Carrega o GIS só quando há Client ID configurado (build-time).
  useEffect(() => {
    if (!clientId) {
      setScriptState('idle');
      return;
    }

    let mounted = true;
    setScriptState('loading');

    void loadGoogleIdentityServices()
      .then(() => {
        if (mounted) setScriptState('ready');
      })
      .catch(() => {
        if (mounted) setScriptState('error');
      });

    return () => {
      mounted = false;
    };
  }, [clientId]);

  // Renderiza o botão oficial do Google dentro do card.
  useEffect(() => {
    if (scriptState !== 'ready' || !clientId) return;
    const google = window.google;
    const container = buttonRef.current;
    if (!google?.accounts?.id || !container) return;

    google.accounts.id.initialize({
      client_id: clientId,
      callback: (response) => void handleCredential(response),
      auto_select: false,
      cancel_on_tap_outside: true,
    });

    container.innerHTML = '';
    google.accounts.id.renderButton(container, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
      logo_alignment: 'left',
      width: 300,
      locale: 'pt-BR',
    });
  }, [scriptState, clientId, handleCredential]);

  const googleReady = Boolean(clientId) && scriptState === 'ready';

  return (
    <div className="min-h-screen bg-[#FAF8F5] relative overflow-hidden flex items-center justify-center p-4">
      {/* Fundo decorativo (terracota/areia) */}
      <div className="pointer-events-none absolute -top-32 -right-24 w-80 h-80 rounded-full bg-brand-500/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -left-24 w-96 h-96 rounded-full bg-amber-500/10 blur-3xl" />

      <div className="w-full max-w-md relative">
        <div className="bg-white rounded-3xl border border-gray-100 shadow-xl shadow-brand-900/5 p-7 sm:p-9">
          {/* Marca */}
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full border border-gray-200 overflow-hidden bg-white flex items-center justify-center shrink-0">
              <img
                src="/logo-malas-slz.jpg"
                alt="Malas SLZ"
                className="w-full h-full object-cover"
                onError={(event) => {
                  (event.currentTarget as HTMLElement).style.display = 'none';
                }}
              />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h1 className="text-base font-bold text-graphite-900 leading-tight">Malas SLZ</h1>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-brand-50 text-brand-600 border border-brand-100">
                  CRM Fácil
                </span>
              </div>
              <p className="text-[11px] text-gray-500">Atendimento inteligente no WhatsApp</p>
            </div>
          </div>

          <div className="mt-7">
            <h2 className="text-xl font-bold text-graphite-900">Entrar no CRM</h2>
            <p className="text-xs text-gray-500 mt-1.5 leading-relaxed">
              Use sua conta Google corporativa. O acesso é liberado por convite do administrador
              da loja.
            </p>
          </div>

          {sessionExpired && !error && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-800">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Sua sessão expirou. Entre novamente para continuar.</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              aria-live="polite"
              className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-[11px] text-rose-700"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Botão Google (GIS) */}
          <div className="mt-6">
            {googleReady ? (
              <div className="flex flex-col items-center gap-2">
                <div ref={buttonRef} className="flex justify-center min-h-[44px]" />
                {busy && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-gray-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Validando seu acesso...
                  </span>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled
                  className="w-full h-11 rounded-full border border-gray-200 bg-gray-50 text-gray-400 text-sm font-semibold flex items-center justify-center gap-2.5 cursor-not-allowed"
                >
                  <span className="w-5 h-5 rounded-full bg-white border border-gray-200 flex items-center justify-center text-[11px] font-bold text-gray-400">
                    G
                  </span>
                  Entrar com Google
                </button>
                <p className="text-center text-[10px] text-gray-400 leading-relaxed">
                  {!clientId
                    ? 'Login com Google aguardando configuração do Client ID (VITE_GOOGLE_CLIENT_ID).'
                    : scriptState === 'error'
                      ? 'Não foi possível carregar o Google. Verifique a conexão e recarregue a página.'
                      : 'Carregando o login do Google...'}
                </p>
              </div>
            )}
          </div>

          {/* Convite + segurança */}
          <div className="mt-7 space-y-2.5 border-t border-gray-100 pt-5">
            <div className="flex items-start gap-2 text-[11px] text-gray-600">
              <Lock className="w-3.5 h-3.5 mt-0.5 text-brand-500 shrink-0" />
              <span>
                <strong className="text-gray-700">Acesso por convite.</strong> Só e-mails
                cadastrados pela loja entram. Não há cadastro aberto.
              </span>
            </div>
            <div className="flex items-start gap-2 text-[11px] text-gray-600">
              <ShieldCheck className="w-3.5 h-3.5 mt-0.5 text-emerald-600 shrink-0" />
              <span>
                Sessão protegida em cookie <strong className="text-gray-700">httpOnly</strong>. Nada
                de senha: a autenticação é feita pelo Google.
              </span>
            </div>
            {busy && (
              <div className="flex items-center gap-1.5 text-[11px] text-brand-600">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Conectando à sua loja...
              </div>
            )}
          </div>
        </div>

        <p className="text-center text-[10px] text-gray-400 mt-4">
          CRM Fácil com IA · Malas SLZ · São Luís/MA
        </p>
      </div>
    </div>
  );
};
