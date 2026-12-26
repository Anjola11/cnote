import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import type { Theme } from '../types';
import { useAuth } from './AuthContext';
import { preferencesApi } from '../services/api';

interface ThemeContextType {
  theme: Theme;
  isDark: boolean;
  setTheme: (next: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType>({
  theme: 'light',
  isDark: false,
  setTheme: () => {},
  toggleTheme: () => {},
});

function isValidTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { user, setUser } = useAuth();
  const [theme, setThemeState] = useState<Theme>(() => {
    const stored = localStorage.getItem('cnote-theme');
    return isValidTheme(stored) ? stored : 'system';
  });

  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
    const stored = localStorage.getItem('cnote-theme');
    if (stored === 'dark' || stored === 'light') return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  // Sync with user preferences once loaded
  useEffect(() => {
    const serverTheme = user?.preferences?.theme;
    if (isValidTheme(serverTheme)) {
      setThemeState(prev => {
        if (prev !== serverTheme) {
          localStorage.setItem('cnote-theme', serverTheme);
          return serverTheme;
        }
        return prev;
      });
    }
  }, [user?.preferences?.theme]);

  useEffect(() => {
    if (theme === 'system') {
      setResolvedTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } else {
      setResolvedTheme(theme);
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = () => {
      if (theme === 'system') {
        setResolvedTheme(mediaQuery.matches ? 'dark' : 'light');
      }
    };
    mediaQuery.addEventListener('change', handleSystemChange);
    return () => mediaQuery.removeEventListener('change', handleSystemChange);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    localStorage.setItem('cnote-theme', next);
    if (user) {
      setUser(prev =>
        prev
          ? {
              ...prev,
              preferences: {
                ...(prev.preferences || {}),
                theme: next,
              },
            }
          : prev
      );
      preferencesApi.update('theme', next).catch(() => {});
    }
  }, [user, setUser]);

  const toggleTheme = useCallback(() => {
    const next: Theme = theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light';
    setTheme(next);
  }, [theme, setTheme]);

  const value = useMemo(
    () => ({ theme, isDark: resolvedTheme === 'dark', setTheme, toggleTheme }),
    [theme, resolvedTheme, setTheme, toggleTheme]
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useThemeContext() {
  return useContext(ThemeContext);
}

export default ThemeContext;
