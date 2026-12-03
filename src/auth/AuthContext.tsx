import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { AuthMe, AuthStore, AuthUser, UserRole } from '../types';
import { apiService, SESSION_EXPIRED_EVENT } from '../services/api';

interface AuthContextType {
  user: AuthUser | null;
  store: AuthStore | null;
  /** `true` enquanto a primeira consulta a `/api/auth/me` não terminou. */
  loading: boolean;
  /** `true` quando a API respondeu 401 (sessão expirada/revogada). */
  sessionExpired: boolean;
  loginWithGoogle: (credential: string) => Promise<AuthMe>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  hasRole: (...roles: UserRole[]) => boolean;
  canAdmin: boolean;
  canDev: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [store, setStore] = useState<AuthStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  const applySession = useCallback((me: AuthMe | null) => {
    setUser(me?.user ?? null);
    setStore(me?.store ?? null);
  }, []);

  useEffect(() => {
    let mounted = true;

    void apiService
      .getMe()
      .then((me) => {
        if (!mounted) return;
        applySession(me);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [applySession]);

  // Qualquer 401 vindo da API derruba a sessão local e volta para o login.
  useEffect(() => {
    const handleSessionExpired = () => {
      setUser(null);
      setStore(null);
      setSessionExpired(true);
    };

    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  const refresh = useCallback(async () => {
    const me = await apiService.getMe();
    applySession(me);
  }, [applySession]);

  const loginWithGoogle = useCallback(async (credential: string): Promise<AuthMe> => {
    const me = await apiService.loginWithGoogle(credential);
    setSessionExpired(false);
    applySession(me);
    return me;
  }, [applySession]);

  const logout = useCallback(async () => {
    await apiService.logout();
    setUser(null);
    setStore(null);
    setSessionExpired(false);
  }, []);

  const hasRole = useCallback(
    (...roles: UserRole[]) => Boolean(user && roles.includes(user.role)),
    [user],
  );

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      store,
      loading,
      sessionExpired,
      loginWithGoogle,
      logout,
      refresh,
      hasRole,
      canAdmin: user?.role === 'ADMIN',
      canDev:
        user?.role === 'DEV' || (user?.role === 'ADMIN' && user?.devAccess === true),
    }),
    [user, store, loading, sessionExpired, loginWithGoogle, logout, refresh, hasRole],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth deve ser usado dentro de um AuthProvider');
  }
  return context;
};
