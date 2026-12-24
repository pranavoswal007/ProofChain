import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { clearWizardDraft, hasUnsavedWizardDraft } from '@/lib/wizardDraftStore';

export type UserRole = 'Admin' | 'Manager' | 'Warehouse' | 'Supplier';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  orgId: string;
  supplierId?: string;
  currency: string;
  blindReceiving: boolean;
  warehouseCanSeePrices: boolean;
  requireDriverSignatureOrReason?: boolean;
  minDeliveryPhotos?: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  isOfflineSession: boolean;
  setSession: (token: string, user: AuthUser) => void;
  refreshAccessToken: () => Promise<'refreshed' | 'unauthorized' | 'network_error'>;
  logout: () => Promise<boolean>;
}

const CACHED_IDENTITY_KEY = 'proofchain_cached_identity_v1';

// Access token lives strictly in JS memory — NEVER persisted to localStorage or sessionStorage.
let inMemoryAccessToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;
let onRefreshSuccessCallback: ((user: AuthUser, token: string) => void) | null = null;
let onNetworkOfflineCallback: ((hasCachedUser: boolean) => void) | null = null;
let inFlightRefreshPromise: Promise<
  | { status: 'refreshed'; token: string; user: AuthUser }
  | { status: 'unauthorized' }
  | { status: 'network_error' }
> | null = null;

export function getInMemoryToken(): string | null {
  return inMemoryAccessToken;
}

export function setInMemoryToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function notifyUnauthorizedSession(): void {
  onUnauthorizedCallback?.();
}

export function getCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = /(?:^|;\s*)proofchain_csrf=([^;]+)/.exec(document.cookie);
  return match ? decodeURIComponent(match[1]!) : null;
}

function loadCachedIdentity(): AuthUser | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHED_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUser;
    if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.orgId || !parsed.role) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedIdentity(identity: AuthUser | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!identity) {
      localStorage.removeItem(CACHED_IDENTITY_KEY);
    } else {
      // Explicitly strip any unexpected token field; ONLY non-secret profile fields are cached.
      const nonSecret: AuthUser = {
        id: identity.id,
        name: identity.name,
        email: identity.email,
        role: identity.role,
        orgId: identity.orgId,
        ...(identity.supplierId ? { supplierId: identity.supplierId } : {}),
        currency: identity.currency,
        blindReceiving: Boolean(identity.blindReceiving),
        warehouseCanSeePrices: Boolean(identity.warehouseCanSeePrices),
        requireDriverSignatureOrReason: identity.requireDriverSignatureOrReason ?? true,
        minDeliveryPhotos: identity.minDeliveryPhotos ?? 1,
      };
      localStorage.setItem(CACHED_IDENTITY_KEY, JSON.stringify(nonSecret));
    }
  } catch {
    // Ignore storage errors
  }
}

export async function executeSharedRefresh(): Promise<
  | { status: 'refreshed'; token: string; user: AuthUser }
  | { status: 'unauthorized' }
  | { status: 'network_error' }
> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  inFlightRefreshPromise = (async () => {
    const csrf = getCsrfCookie();
    if (!csrf) {
      inMemoryAccessToken = null;
      saveCachedIdentity(null);
      onUnauthorizedCallback?.();
      return { status: 'unauthorized' } as const;
    }

    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
        credentials: 'include',
      });

      if (res.status === 401 || res.status === 403 || res.status === 400) {
        inMemoryAccessToken = null;
        saveCachedIdentity(null);
        onUnauthorizedCallback?.();
        return { status: 'unauthorized' } as const;
      }

      if (!res.ok) {
        onNetworkOfflineCallback?.(Boolean(loadCachedIdentity()));
        return { status: 'network_error' } as const;
      }

      const json = await res.json();
      const nextToken = json.data?.token as string | undefined;
      const u = json.data?.user;
      if (nextToken && u) {
        const nextUser: AuthUser = {
          id: u.id ?? u.userId,
          name: u.name,
          email: u.email,
          role: u.role,
          orgId: u.orgId,
          supplierId: u.supplierId,
          currency: u.currency ?? 'INR',
          blindReceiving: Boolean(u.blindReceiving),
          warehouseCanSeePrices: Boolean(u.warehouseCanSeePrices),
          requireDriverSignatureOrReason: u.requireDriverSignatureOrReason ?? true,
          minDeliveryPhotos: u.minDeliveryPhotos ?? 1,
        };
        inMemoryAccessToken = nextToken;
        saveCachedIdentity(nextUser);
        onRefreshSuccessCallback?.(nextUser, nextToken);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('proofchain:auth-updated'));
        }
        return { status: 'refreshed', token: nextToken, user: nextUser } as const;
      }

      inMemoryAccessToken = null;
      saveCachedIdentity(null);
      onUnauthorizedCallback?.();
      return { status: 'unauthorized' } as const;
    } catch {
      inMemoryAccessToken = null;
      onNetworkOfflineCallback?.(Boolean(loadCachedIdentity()));
      return { status: 'network_error' } as const;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => inMemoryAccessToken);
  const [user, setUser] = useState<AuthUser | null>(() => loadCachedIdentity());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isOfflineSession, setIsOfflineSession] = useState<boolean>(false);

  const clearSessionState = useCallback(() => {
    inMemoryAccessToken = null;
    saveCachedIdentity(null);
    setToken(null);
    setUser(null);
    setIsOfflineSession(false);
  }, []);

  useEffect(() => {
    onUnauthorizedCallback = clearSessionState;
    onRefreshSuccessCallback = (nextUser, nextToken) => {
      setToken(nextToken);
      setUser(nextUser);
      setIsOfflineSession(false);
    };
    onNetworkOfflineCallback = (hasCached) => {
      setToken(null);
      setIsOfflineSession(hasCached);
    };
    return () => {
      if (onUnauthorizedCallback === clearSessionState) {
        onUnauthorizedCallback = null;
        onRefreshSuccessCallback = null;
        onNetworkOfflineCallback = null;
      }
    };
  }, [clearSessionState]);

  const refreshAccessToken = useCallback(async (): Promise<
    'refreshed' | 'unauthorized' | 'network_error'
  > => {
    const result = await executeSharedRefresh();
    return result.status;
  }, []);

  useEffect(() => {
    let active = true;
    async function hydrate() {
      await refreshAccessToken();
      if (active) setIsLoading(false);
    }
    void hydrate();

    const handleOnline = () => {
      if (loadCachedIdentity() && !inMemoryAccessToken) {
        void refreshAccessToken();
      }
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshAccessToken]);

  const setSession = useCallback((nextToken: string, nextUser: AuthUser) => {
    inMemoryAccessToken = nextToken;
    saveCachedIdentity(nextUser);
    setToken(nextToken);
    setUser(nextUser);
    setIsOfflineSession(false);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('proofchain:auth-updated'));
    }
  }, []);

  const logout = useCallback(async (): Promise<boolean> => {
    if (user && hasUnsavedWizardDraft(user.orgId, user.id)) {
      const confirmed = window.confirm(
        'You have an unsent receiving draft on this device. Signing out will clear your local draft and queued photos. Continue?',
      );
      if (!confirmed) return false;
      await clearWizardDraft(user.orgId, user.id);
    }

    const csrf = getCsrfCookie();
    try {
      await fetch('/api/v1/auth/logout', {
        method: 'POST',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
        credentials: 'include',
      });
    } catch {
      // Clear local session regardless of network state
    }

    clearSessionState();
    return true;
  }, [user, clearSessionState]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        isOfflineSession,
        setSession,
        refreshAccessToken,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
