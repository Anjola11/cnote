import { lazy, Suspense } from 'react';
import { createBrowserRouter, RouterProvider, Navigate, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import CnoteLoader from './components/ui/CnoteLoader';
import { Toaster } from 'react-hot-toast';
import { HelmetProvider } from 'react-helmet-async';
import { LoaderProvider } from './context/LoaderContext';

const LandingPage = lazy(() => import('./pages/LandingPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const SignupPage = lazy(() => import('./pages/SignupPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const VerifyOtpPage = lazy(() => import('./pages/VerifyOtpPage'));
const FeedPage = lazy(() => import('./pages/FeedPage'));
const EditorPage = lazy(() => import('./pages/EditorPage'));
const PublicNotePage = lazy(() => import('./pages/PublicNotePage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const BinPage = lazy(() => import('./pages/BinPage'));
const FormsListPage = lazy(() => import('./pages/FormsListPage'));
const FormBuilderPage = lazy(() => import('./pages/FormBuilderPage'));
const FormResponsesPage = lazy(() => import('./pages/FormResponsesPage'));
const PublicFormPage = lazy(() => import('./pages/PublicFormPage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 1,
    },
  },
});

function isSafeInternalPath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && path !== '/login';
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  if (isLoading) return <CnoteLoader />;
  if (!user) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from: returnTo }} />;
  }
  if (!user.is_verified) return <Navigate to="/verify" replace />;
  return <>{children}</>;
}

function RedirectIfAuth({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  if (isLoading) return <CnoteLoader />;
  if (user && user.is_verified) {
    const rawFrom = (location.state as { from?: unknown } | null)?.from;
    const target = isSafeInternalPath(rawFrom) ? rawFrom : '/feed';
    return <Navigate to={target} replace />;
  }
  return <>{children}</>;
}

const withSuspense = (element: React.ReactNode) => (
  <Suspense fallback={<CnoteLoader />}>{element}</Suspense>
);

const router = createBrowserRouter([
  { path: '/', element: withSuspense(<LandingPage />) },
  { path: '/login', element: <RedirectIfAuth>{withSuspense(<LoginPage />)}</RedirectIfAuth> },
  { path: '/signup', element: <RedirectIfAuth>{withSuspense(<SignupPage />)}</RedirectIfAuth> },
  { path: '/forgot-password', element: <RedirectIfAuth>{withSuspense(<ForgotPasswordPage />)}</RedirectIfAuth> },
  { path: '/verify', element: withSuspense(<VerifyOtpPage />) },
  { path: '/feed', element: <RequireAuth>{withSuspense(<FeedPage />)}</RequireAuth> },
  { path: '/bin', element: <RequireAuth>{withSuspense(<BinPage />)}</RequireAuth> },
  { path: '/editor/:id', element: <RequireAuth>{withSuspense(<EditorPage />)}</RequireAuth> },
  { path: '/profile', element: <RequireAuth>{withSuspense(<ProfilePage />)}</RequireAuth> },
  { path: '/forms', element: <RequireAuth>{withSuspense(<FormsListPage />)}</RequireAuth> },
  { path: '/forms/:id/edit', element: <RequireAuth>{withSuspense(<FormBuilderPage />)}</RequireAuth> },
  { path: '/forms/:id/responses', element: <RequireAuth>{withSuspense(<FormResponsesPage />)}</RequireAuth> },
  { path: '/public/note/:shareToken', element: withSuspense(<PublicNotePage />) },
  { path: '/public/forms/:id', element: withSuspense(<PublicFormPage />) },
  { path: '*', element: withSuspense(<NotFoundPage />) },
]);

export default function App() {
  return (
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <LoaderProvider>
            <ThemeProvider>
              <Toaster position="top-center" toastOptions={{ style: { background: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border)' } }} />
              <RouterProvider router={router} />
            </ThemeProvider>
          </LoaderProvider>
        </AuthProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}
