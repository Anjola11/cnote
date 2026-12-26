import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import CnoteLoader from '../components/ui/CnoteLoader';

interface LoaderContextType {
  setIsLoading: (loading: boolean) => void;
}

const LoaderContext = createContext<LoaderContextType | undefined>(undefined);

export function LoaderProvider({ children }: { children: React.ReactNode }) {
  const [isLoading, setIsLoading] = useState(false);

  const setGlobalLoading = useCallback((loading: boolean) => {
    setIsLoading(loading);
  }, []);

  const value = useMemo(() => ({ setIsLoading: setGlobalLoading }), [setGlobalLoading]);

  return (
    <LoaderContext.Provider value={value}>
      {children}
      {isLoading && <CnoteLoader />}
    </LoaderContext.Provider>
  );
}

export function useLoader() {
  const context = useContext(LoaderContext);
  if (context === undefined) {
    throw new Error('useLoader must be used within a LoaderProvider');
  }
  return context;
}
