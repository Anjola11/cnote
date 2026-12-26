import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clear as clearIdb } from 'idb-keyval';
import type { User } from '../types';
import { authApi } from '../services/api';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, confirmPassword: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  isLoading: true,
  setUser: () => {},
  login: async () => {},
  signup: async () => {},
  logout: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    authApi.me()
      .then(res => {
        setUser(res.data);
      })
      .catch(() => {
        // Not logged in, ignore
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    queryClient.clear();
    const res = await authApi.login(email, password);
    setUser(res.data.data);
  }, [queryClient]);

  const signup = useCallback(async (email: string, password: string, confirmPassword: string) => {
    queryClient.clear();
    const res = await authApi.signup(email, password, confirmPassword);
    setUser(res.data.data);
  }, [queryClient]);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // ignore
    }
    queryClient.clear();
    clearIdb().catch(() => {});
    setUser(null);
  }, [queryClient]);

  const value = useMemo(
    () => ({ user, isLoading, setUser, login, signup, logout }),
    [user, isLoading, login, signup, logout]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

export default AuthContext;
