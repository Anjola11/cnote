import axios from 'axios';
import type { Note, NoteListItem, Category } from '../types';

const getBaseURL = () => {
  const envUrl = import.meta.env.VITE_API_URL;
  if (!envUrl) return '/api/v1';
  // Ensure it doesn't have a trailing slash before appending
  const cleanUrl = envUrl.endsWith('/') ? envUrl.slice(0, -1) : envUrl;
  // Append /api/v1 if not already present
  return cleanUrl.endsWith('/api/v1') ? cleanUrl : `${cleanUrl}/api/v1`;
};

const api = axios.create({
  baseURL: getBaseURL(),
  withCredentials: true, // httpOnly cookie auth
});

function getCookie(name: string): string | null {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
  return null;
}

api.interceptors.request.use(
  config => {
    if (config.method && ['post', 'put', 'patch', 'delete'].includes(config.method.toLowerCase())) {
      const csrfToken = getCookie('csrf_token');
      if (csrfToken) {
        config.headers['X-CSRF-Token'] = csrfToken;
      }
    }
    return config;
  },
  error => Promise.reject(error)
);

import toast from 'react-hot-toast';

/**
 * Strips internal details (UUIDs, stack traces, field names) from backend messages
 * and returns a clean, user-friendly string.
 */
function sanitizeErrorMessage(raw: string): string {
  if (!raw) return '';
  // Strip UUIDs like [UID:xxxx-xxxx...]
  let cleaned = raw.replace(/\[?UID:\s*[a-f0-9-]+\]?/gi, '').trim();
  // Strip raw UUIDs
  cleaned = cleaned.replace(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi, '').trim();
  // Strip field-level validation prefixes like "body -> email"
  cleaned = cleaned.replace(/body\s*->\s*\w+\s*/gi, '').trim();
  // Remove double spaces and trailing punctuation artifacts
  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/^[:\s]+/, '').trim();
  return cleaned || 'Something went wrong. Please try again.';
}

/**
 * Maps common backend error messages to user-friendly ones.
 * Returns null if no mapping found (caller should use sanitized original).
 */
function mapToUserMessage(_status: number, raw: string): { message: string; action?: 'redirect-verify' | 'redirect-login' } | null {
  const lower = (raw || '').toLowerCase();

  // Verification-related
  if (lower.includes('not verified') || lower.includes('verify your') || lower.includes('account not verified')) {
    return { message: 'Please verify your email to continue.', action: 'redirect-verify' };
  }
  // Auth / session
  if (lower.includes('session expired') || lower.includes('token has been revoked')) {
    return { message: 'Your session has expired. Please log in again.', action: 'redirect-login' };
  }
  if (lower.includes('not authenticated') || lower.includes('could not validate')) {
    return { message: 'Please log in to continue.', action: 'redirect-login' };
  }
  // Common user errors
  if (lower.includes('already exists') || lower.includes('already registered')) {
    return { message: 'An account with this email already exists.' };
  }
  if (lower.includes('invalid credentials') || lower.includes('incorrect password') || lower.includes('wrong password')) {
    return { message: 'Invalid email or password.' };
  }
  if (lower.includes('user not found') || lower.includes('no user found')) {
    return { message: 'No account found with that email.' };
  }
  if (lower.includes('passwords do not match')) {
    return { message: 'Passwords do not match.' };
  }
  if (lower.includes('otp') && lower.includes('attempts remaining')) {
    return { message: sanitizeErrorMessage(raw) };
  }
  if (lower.includes('otp') && (lower.includes('invalid') || lower.includes('expired') || lower.includes('incorrect'))) {
    return { message: 'Invalid or expired verification code. Please try again.' };
  }
  if (lower.includes('rate limit') || lower.includes('too many')) {
    return { message: 'Too many attempts. Please wait a moment and try again.' };
  }
  if (lower.includes('file type') || lower.includes('mime type') || lower.includes('octet-stream') || lower.includes('format')) {
    return { message: 'This file format is not supported. Please use a standard image like JPEG or PNG.' };
  }
  if (lower.includes('size') && lower.includes('exceeds')) {
    const mbMatch = raw.match(/(\d+(?:\.\d+)?)\s*mb/i);
    if (mbMatch) {
      return { message: `The file is too large. Please upload an image smaller than ${mbMatch[1]}MB.` };
    }
    return { message: sanitizeErrorMessage(raw) };
  }

  return null;
}

/** Extract the most useful message string from an error response */
function extractBackendMessage(data: any): string {
  if (!data) return '';
  if (typeof data.message === 'string') return data.message;
  if (typeof data.detail === 'string') return data.detail;
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    return data.errors.map((e: any) => e.message || e.msg || '').join('. ');
  }
  return '';
}

// Prevent redirect storms
const SAFE_PAGES = ['/login', '/signup', '/', '/verify', '/forgot-password'];
function isSafePage(path: string) {
  return SAFE_PAGES.includes(path) || path.startsWith('/public/');
}

const AUTH_ACTION_ENDPOINTS = [
  '/auth/login',
  '/auth/signup',
  '/auth/verify-otp',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/renew-access-token',
  '/auth/change-password',
];

function isAuthActionEndpoint(url?: string) {
  if (!url) return false;
  return AUTH_ACTION_ENDPOINTS.some(endpoint => url.includes(endpoint));
}

let isRefreshing = false;
let failedQueue: any[] = [];

const processQueue = (error: any, token: string | null = null) => {
  failedQueue.forEach(prom => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token);
    }
  });
  failedQueue = [];
};

// Response interceptor
api.interceptors.response.use(
  response => response,
  async error => {
    const originalRequest = error.config;
    const currentPath = window.location.pathname;
    const isAuthAction = isAuthActionEndpoint(originalRequest?.url);

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isAuthAction) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then(() => {
            return api(originalRequest);
          })
          .catch(err => {
            return Promise.reject(err);
          });
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        await api.post('/auth/renew-access-token');
        isRefreshing = false;
        processQueue(null);
        return api(originalRequest);
      } catch (refreshError) {
        isRefreshing = false;
        processQueue(refreshError);
        if (!isSafePage(currentPath)) {
          toast.error('Your session has expired. Please log in again.', { id: 'session-expired' });
          window.location.href = '/login';
        }
        return Promise.reject(refreshError);
      }
    }

    if (error.response) {
      const { status, data, headers } = error.response;
      const rawMsg = extractBackendMessage(data);
      const mapped = mapToUserMessage(status, rawMsg);

      if (status === 401) {
        if (!isSafePage(currentPath) && !isAuthAction) {
          toast.error(mapped?.message || 'Your session has expired. Please log in again.', { id: 'session-expired' });
          window.location.href = '/login';
        }
      } else if (status === 403) {
        if (mapped?.action === 'redirect-verify') {
          if (!isSafePage(currentPath) && currentPath !== '/verify') {
            window.location.href = '/verify';
          }
        } else {
          toast.error(mapped?.message || 'You do not have permission to perform this action.');
        }
      } else if (status === 429) {
        const retryAfter = Number(data?.retry_after ?? headers?.['retry-after']);
        const waitText = Number.isFinite(retryAfter) && retryAfter > 0
          ? ` Please wait ${Math.ceil(retryAfter)}s and try again.`
          : ' Please wait a moment.';
        toast.error(`You're doing that too fast.${waitText}`, { id: 'rate-limit' });
      } else if (status >= 500) {
        toast.error('Something went wrong on our end. Please try again later.', { id: 'server-error' });
      }
    } else if (error.request) {
      toast.error('Network error. Please check your connection.', { id: 'network-error' });
    }
    return Promise.reject(error);
  }
);

/** Helper to get a clean user-facing error from a caught axios error */
export function getUserErrorMessage(err: any, fallback = 'Something went wrong. Please try again.'): string {
  const raw = extractBackendMessage(err?.response?.data);
  const mapped = mapToUserMessage(err?.response?.status, raw);
  if (mapped) return mapped.message;
  if (raw) return sanitizeErrorMessage(raw);
  return fallback;
}

export const preferencesApi = {
  get: () => 
    api.get('/preferences/').then(r => r.data.data),
  update: (key: string, value: string) => 
    api.patch('/preferences/', { key, value }).then(r => r.data.data),
};

export const notesApi = {
  list: (category?: Category, params?: { limit?: number; offset?: number; q?: string; sort?: string }) =>
    api
      .get<{ data: NoteListItem[] }>('/notes/', {
        params: {
          category,
          limit: params?.limit ?? 20,
          offset: params?.offset ?? 0,
          ...(params?.q ? { q: params.q } : {}),
          ...(params?.sort ? { sort: params.sort } : {}),
        },
      })
      .then(r => r.data.data),
  listPage: (category?: Category, params?: { limit?: number; offset?: number; q?: string; sort?: string }) =>
    api
      .get<{ data: NoteListItem[] }>('/notes/', {
        params: {
          category,
          limit: params?.limit ?? 20,
          offset: params?.offset ?? 0,
          ...(params?.q ? { q: params.q } : {}),
          ...(params?.sort ? { sort: params.sort } : {}),
        },
      })
      .then(r => {
        const items = r.data.data;
        const rawTotal = r.headers['x-total-count'];
        const parsedTotal = rawTotal !== undefined ? parseInt(String(rawTotal), 10) : NaN;
        return {
          items,
          total: Number.isFinite(parsedTotal) ? parsedTotal : items.length,
        };
      }),
  listDeleted: (params?: { limit?: number; offset?: number }) =>
    api
      .get<{ data: NoteListItem[] }>('/notes/bin', {
        params: { limit: params?.limit ?? 50, offset: params?.offset ?? 0 },
      })
      .then(r => r.data.data),
  get: (id: string) =>
    api.get<{ data: Note }>(`/notes/${id}`).then(r => r.data.data),
  create: (category: Category) =>
    api.post<{ data: Note }>('/notes/', { category }).then(r => r.data.data),
  patch: (id: string, data: Partial<Note>) => {
    if (data.title !== undefined) {
      return api.patch<{ data: Note }>(`/notes/${id}/title`, { title: data.title }).then(r => r.data.data);
    }
    if (data.content !== undefined) {
      return api.patch<{ data: Note }>(`/notes/${id}/content`, { content: data.content, version: (data as any).version }).then(r => r.data.data);
    }
    if (data.category !== undefined) {
      return api.patch<{ data: Note }>(`/notes/${id}/category`, { category: data.category }).then(r => r.data.data);
    }
    return api.patch<{ data: Note }>(`/notes/${id}`, data).then(r => r.data.data);
  },
  updateCategory: (id: string, category: Category) =>
    api.patch<{ data: Note }>(`/notes/${id}/category`, { category }).then(r => r.data.data),
  delete: (id: string) =>
    api.delete(`/notes/${id}`),
  permanentDelete: (id: string) =>
    api.delete(`/notes/${id}/permanent`).then(r => r.data),
  emptyBin: () =>
    api.delete(`/notes/bin/notes`).then(r => r.data),
  deleteMedia: (noteId: string, publicId: string) => {
    const encoded = publicId.split('/').map(encodeURIComponent).join('/');
    return api.delete(`/notes/${noteId}/media/${encoded}`).then(r => r.data);
  },
  share: (id: string, is_public: boolean) =>
    api.patch(`/notes/${id}/share`, { is_public }).then(r => r.data.data),
  restore: (id: string) =>
    api.post(`/notes/${id}/restore`).then(r => r.data.data),
};

export const publicApi = {
  getNote: (shareToken: string) =>
    api.get<{ data: Note }>(`/public/notes/${shareToken}`).then(r => r.data.data),
};

export const authApi = {
  login: (email: string, password: string) =>
    api.post('/auth/login', { email, password }),
  signup: (email: string, password: string, confirm_password: string) =>
    api.post('/auth/signup', { email, password, confirm_password }),
  verifyOtp: (uid: string | undefined, otp: string, otp_type: string, email?: string) =>
    api.post('/auth/verify-otp', {
      ...(uid ? { uid } : {}),
      ...(email ? { email } : {}),
      otp,
      otp_type,
    }),
  resendOtp: (email: string, otp_type: string) =>
    api.post('/auth/resend-otp', { email, otp_type }),
  forgotPassword: (email: string) =>
    api.post('/auth/forgot-password', { email }),
  resetPassword: (reset_token: string, new_password: string, confirm_password?: string) =>
    api.post('/auth/reset-password', {
      reset_token,
      new_password,
      ...(confirm_password !== undefined ? { confirm_password } : {}),
    }),
  logout: () =>
    api.post('/auth/logout'),
  me: () =>
    api.get('/auth/me').then(r => r.data),
  updateProfile: (data: { display_name?: string; bio?: string }) =>
    api.patch('/auth/me', data).then(r => r.data),
  changePassword: (current_password: string, new_password: string, confirm_password: string) =>
    api.post('/auth/change-password', { current_password, new_password, confirm_password }).then(r => r.data),
};

export const fileApi = {
  uploadAvatar: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/upload/avatar', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }).then(r => r.data);
  },
  uploadNoteImage: (noteId: string, file: File, onProgress?: (percent: number) => void) => {
    const form = new FormData();
    form.append('file', file);
    return api.post(`/upload/note-image/${noteId}`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: onProgress
        ? (evt) => {
            if (evt.total && evt.total > 0) {
              onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
            }
          }
        : undefined,
    }).then(r => r.data);
  },
};

export default api;
