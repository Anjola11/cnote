import api from './api';
import type {
  AnswerIn,
  Form,
  FormField,
  FormListItem,
  FormResponseItem,
  PublicForm,
  ResponseSummaryField,
  UploadedFormImage,
} from '../types/forms';

export const formsApi = {
  // ── CRUD ────────────────────────────────────────────────────────────────
  list: (params?: { limit?: number; offset?: number; q?: string; status?: string; sort?: string }) =>
    api.get<{ data: FormListItem[] }>('/forms/', { params }).then(r => r.data.data),

  listPage: (params?: { limit?: number; offset?: number; q?: string; status?: string; sort?: string }) =>
    api.get<{ data: FormListItem[] }>('/forms/', { params }).then(r => {
      const items = r.data.data;
      const rawTotal = r.headers['x-total-count'];
      const parsedTotal = rawTotal !== undefined ? parseInt(String(rawTotal), 10) : NaN;
      return {
        items,
        total: Number.isFinite(parsedTotal) ? parsedTotal : items.length,
      };
    }),

  get: (id: string) =>
    api.get<{ data: Form }>(`/forms/${id}`).then(r => r.data.data),

  getPreview: (id: string) =>
    api.get<{ data: PublicForm }>(`/forms/${id}/preview`).then(r => r.data.data),

  duplicate: (id: string) =>
    api.post<{ data: Form }>(`/forms/${id}/duplicate`).then(r => r.data.data),

  create: (data: { title?: string; description?: string; layout_type?: string }) =>
    api.post<{ data: Form }>('/forms/', data).then(r => r.data.data),

  update: (id: string, data: Partial<Form>) =>
    api.patch<{ data: Form }>(`/forms/${id}`, data).then(r => r.data.data),

  delete: (id: string) =>
    api.delete(`/forms/${id}`),

  restore: (id: string) =>
    api.post(`/forms/${id}/restore`).then(r => r.data.data),

  publish: (id: string) =>
    api.post<{ data: Form }>(`/forms/${id}/publish`).then(r => r.data.data),

  listDeleted: (params?: { limit?: number; offset?: number }) =>
    api.get<{ data: FormListItem[] }>('/forms/bin', { params }).then(r => r.data.data),

  // ── Fields ───────────────────────────────────────────────────────────────
  createField: (formId: string, data: Partial<FormField>) =>
    api.post<{ data: FormField }>(`/forms/${formId}/fields`, data).then(r => r.data.data),

  updateField: (formId: string, fieldId: string, data: Partial<FormField>) =>
    api.patch<{ data: FormField }>(`/forms/${formId}/fields/${fieldId}`, data).then(r => r.data.data),

  deleteField: (formId: string, fieldId: string) =>
    api.delete(`/forms/${formId}/fields/${fieldId}`),

  reorderFields: (formId: string, field_ids: string[], page_updates?: Record<string, number>) =>
    api.patch<{ data: Form }>(`/forms/${formId}/fields/reorder`, {
      field_ids,
      ...(page_updates && Object.keys(page_updates).length > 0 ? { page_updates } : {}),
    }).then(r => r.data.data),

  // ── Responses ────────────────────────────────────────────────────────────
  listResponses: (formId: string, params?: { limit?: number; offset?: number; q?: string; sort?: 'newest' | 'oldest' }) =>
    api.get<{ data: FormResponseItem[] }>(`/forms/${formId}/responses`, { params }).then(r => r.data.data),

  listResponsesPage: (formId: string, params?: { limit?: number; offset?: number; q?: string; sort?: 'newest' | 'oldest' }) =>
    api.get<{ data: FormResponseItem[] }>(`/forms/${formId}/responses`, { params }).then(r => {
      const items = r.data.data;
      const rawTotal = r.headers['x-total-count'];
      const parsedTotal = rawTotal !== undefined ? parseInt(String(rawTotal), 10) : NaN;
      return {
        items,
        total: Number.isFinite(parsedTotal) ? parsedTotal : items.length,
      };
    }),

  deleteResponse: (formId: string, responseId: string) =>
    api.delete(`/forms/${formId}/responses/${responseId}`).then(r => r.data),

  bulkDeleteResponses: (formId: string, responseIds: string[]) =>
    api.post(`/forms/${formId}/responses/bulk-delete`, { response_ids: responseIds }).then(r => r.data),

  editResponse: (formId: string, responseId: string, answers: AnswerIn[]) =>
    api.patch<{ data: FormResponseItem }>(`/forms/${formId}/responses/${responseId}`, { answers }).then(r => r.data.data),

  getSummary: (formId: string) =>
    api.get<{ data: ResponseSummaryField[] }>(`/forms/${formId}/responses/summary`).then(r => r.data.data),

  exportResponsesCsv: async (
    formId: string,
    optionsOrFields?: string[] | {
      fields?: string[];
      includeIndex?: boolean;
      includeId?: boolean;
      includeTimestamp?: boolean;
      filename?: string;
      sort?: 'newest' | 'oldest';
      responseIds?: string[];
    }
  ): Promise<Blob> => {
    const params: Record<string, any> = {};

    if (Array.isArray(optionsOrFields)) {
      if (optionsOrFields.length > 0) {
        params.fields = optionsOrFields.join(',');
      }
    } else if (optionsOrFields) {
      if (optionsOrFields.fields && optionsOrFields.fields.length > 0) {
        params.fields = optionsOrFields.fields.join(',');
      }
      if (optionsOrFields.includeIndex !== undefined) {
        params.include_index = optionsOrFields.includeIndex;
      }
      if (optionsOrFields.includeId !== undefined) {
        params.include_id = optionsOrFields.includeId;
      }
      if (optionsOrFields.includeTimestamp !== undefined) {
        params.include_timestamp = optionsOrFields.includeTimestamp;
      }
      if (optionsOrFields.filename) {
        params.filename = optionsOrFields.filename;
      }
      if (optionsOrFields.sort) {
        params.sort = optionsOrFields.sort;
      }
      if (optionsOrFields.responseIds && optionsOrFields.responseIds.length > 0) {
        params.response_ids = optionsOrFields.responseIds.join(',');
      }
    }

    const response = await api.get(`/forms/${formId}/responses/export`, {
      params,
      responseType: 'blob',
    });
    return response.data as Blob;
  },

  // ── Logo upload ──────────────────────────────────────────────────────────
  uploadLogo: (formId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post<{ data: { public_id: string; url: string } }>(
      `/upload/form-logo/${formId}`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    ).then(r => r.data.data);
  },
};

// ── Public API (no auth needed) ──────────────────────────────────────────────
export const publicFormsApi = {
  getForm: (formId: string) =>
    api.get<{ data: PublicForm }>(`/public/forms/${formId}`).then(r => r.data.data),

  submitResponse: (formId: string, answers: AnswerIn[], idempotencyKey?: string) =>
    api.post(`/public/forms/${formId}/responses`, { answers, idempotency_key: idempotencyKey }).then(r => r.data),

  uploadFieldImage: (
    formId: string,
    fieldId: string,
    file: File,
    onProgress?: (percent: number) => void
  ) => {
    const form = new FormData();
    form.append('file', file);
    return api
      .post<{ data: UploadedFormImage }>(
        `/public/forms/${formId}/fields/${fieldId}/upload`,
        form,
        {
          headers: { 'Content-Type': 'multipart/form-data' },
          onUploadProgress: onProgress
            ? (evt) => {
                if (evt.total && evt.total > 0) {
                  onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
                }
              }
            : undefined,
        }
      )
      .then(r => r.data.data);
  },

  deleteUploadedImage: (formId: string, mediaId: string, claimToken: string) =>
    api
      .delete(`/public/forms/${formId}/uploads/${mediaId}`, {
        params: { claim_token: claimToken },
      })
      .then(r => r.data),
};
