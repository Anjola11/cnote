import {
  useQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { formsApi } from '../services/formsApi';
import type { Form, FormField, FormListItem, FormResponseItem, AnswerIn } from '../types/forms';

export const FORMS_PAGE_SIZE = 24;
export const BIN_FORMS_PAGE_SIZE = 30;

export interface FormsListPageData {
  items: FormListItem[];
  total: number;
}

function mapInfiniteFormsPage(
  old: InfiniteData<FormsListPageData> | undefined,
  updater: (items: FormListItem[]) => FormListItem[]
): InfiniteData<FormsListPageData> | undefined {
  if (!old) return old;
  let removed = 0;
  const pages = old.pages.map(page => {
    const nextItems = updater(page.items);
    removed += page.items.length - nextItems.length;
    return { ...page, items: nextItems };
  });
  return {
    ...old,
    pages: pages.map(page => ({ ...page, total: Math.max(0, page.total - removed) })),
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Returns true if a field ID is a client-generated temp ID (not yet persisted). */
export const isTempId = (id: string) => id.startsWith('temp-');

/** Patch a field in the cache by id. */
function patchField(old: Form | undefined, fieldId: string, patch: Partial<FormField>): Form | undefined {
  if (!old) return old;
  return {
    ...old,
    fields: old.fields.map(f => (f.id === fieldId ? { ...f, ...patch } : f)),
  };
}

// ─── Queries ──────────────────────────────────────────────────────────────────

export function useForms(params?: { limit?: number; offset?: number }) {
  return useQuery({
    queryKey: ['forms', params],
    queryFn: () => formsApi.list(params),
  });
}

export function useInfiniteForms(params?: {
  q?: string;
  status?: string;
  sort?: string;
  pageSize?: number;
}) {
  const pageSize = params?.pageSize ?? FORMS_PAGE_SIZE;
  const q = params?.q?.trim() || undefined;
  const status = params?.status && params.status !== 'all' ? params.status : undefined;
  const sort = params?.sort || 'updated_at';

  return useInfiniteQuery({
    queryKey: ['forms_infinite', q || '', status || 'all', sort],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      formsApi.listPage({ limit: pageSize, offset: pageParam, q, status, sort }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.items.length < pageSize) return undefined;
      const loaded = allPages.reduce((sum, page) => sum + page.items.length, 0);
      if (loaded >= lastPage.total) return undefined;
      return loaded;
    },
    placeholderData: (prev) => prev,
  });
}

export function useDeletedForms() {
  return useQuery({
    queryKey: ['deleted_forms'],
    queryFn: () => formsApi.listDeleted({ limit: BIN_FORMS_PAGE_SIZE, offset: 0 }),
  });
}

export function useInfiniteDeletedForms(pageSize = BIN_FORMS_PAGE_SIZE) {
  return useInfiniteQuery({
    queryKey: ['deleted_forms_infinite'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => formsApi.listDeleted({ limit: pageSize, offset: pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.length < pageSize) return undefined;
      return allPages.reduce((sum, page) => sum + page.length, 0);
    },
  });
}

export function useForm(id: string) {
  return useQuery({
    queryKey: ['form', id],
    queryFn: () => formsApi.get(id),
    enabled: !!id,
  });
}

export function useFormResponses(
  formId: string,
  params?: { limit?: number; offset?: number; q?: string; sort?: 'newest' | 'oldest' }
) {
  return useQuery({
    queryKey: ['form_responses', formId, params],
    queryFn: () => formsApi.listResponses(formId, params),
    enabled: !!formId,
  });
}

export interface FormResponsesPage {
  items: FormResponseItem[];
  total: number;
}

export function useFormResponsesPage(
  formId: string,
  params?: { limit?: number; offset?: number; q?: string; sort?: 'newest' | 'oldest' }
) {
  return useQuery({
    queryKey: ['form_responses', formId, 'page', params],
    queryFn: () => formsApi.listResponsesPage(formId, params),
    enabled: !!formId,
    placeholderData: (prev) => prev,
  });
}

export function useFormSummary(formId: string) {
  return useQuery({
    queryKey: ['form_summary', formId],
    queryFn: () => formsApi.getSummary(formId),
    enabled: !!formId,
  });
}

// ─── Create form ──────────────────────────────────────────────────────────────

export function useCreateForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useMutation({
    mutationFn: () => formsApi.create({ title: 'Untitled Form' }),
    onSuccess: (form) => {
      // Prepend to all matching list caches without waiting for a full refetch
      const newItem = {
        id: form.id,
        title: form.title,
        description: form.description,
        layout_type: form.layout_type,
        is_published: form.is_published,
        accepts_responses: form.accepts_responses,
        closes_at: form.closes_at,
        created_at: form.created_at,
        updated_at: form.updated_at,
        response_count: 0,
      };
      queryClient.setQueriesData<any[]>({ queryKey: ['forms'] }, (old) => [
        newItem,
        ...(old ?? []),
      ]);
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
      navigate(`/forms/${form.id}/edit`);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || 'Failed to create form');
    },
  });
}

// ─── Update form (settings) ────────────────────────────────────────────────────

export function useUpdateForm(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: Partial<Form>) => formsApi.update(formId, data),
    onMutate: async (data) => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, ...data };
      });
      return { previous };
    },
    onError: (err: any, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      const serverMsg = err?.response?.data?.message || err?.response?.data?.detail;
      toast.error(typeof serverMsg === 'string' ? serverMsg : 'Could not save — reverted.');
    },
    onSuccess: () => {
      // Invalidate list so the title/status are fresh there too
      queryClient.invalidateQueries({ queryKey: ['forms'] });
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
    },
  });
}

// ─── Publish ──────────────────────────────────────────────────────────────────

export function usePublishForm(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (_?: void) => formsApi.publish(formId),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, is_published: true };
      });
      return { previous };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      toast.error('Failed to publish — reverted.');
    },
    onSuccess: (form) => {
      queryClient.setQueryData(['form', formId], form);
      queryClient.invalidateQueries({ queryKey: ['forms'] });
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
      toast.success('Form published');
    },
  });
}

// ─── Delete / restore form ────────────────────────────────────────────────────

export function useDeleteForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useMutation({
    mutationFn: (id: string) => formsApi.delete(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['forms'] });
      await queryClient.cancelQueries({ queryKey: ['forms_infinite'] });
      const previousQueries = queryClient.getQueriesData<any[]>({ queryKey: ['forms'] });
      const previousInfinite = queryClient.getQueriesData<InfiniteData<FormsListPageData>>({
        queryKey: ['forms_infinite'],
      });
      queryClient.setQueriesData<any[]>({ queryKey: ['forms'] }, (old) =>
        old?.filter(f => f.id !== id) ?? []
      );
      queryClient.setQueriesData<InfiniteData<FormsListPageData>>(
        { queryKey: ['forms_infinite'] },
        (old) => mapInfiniteFormsPage(old, (items) => items.filter(f => f.id !== id))
      );
      return { previousQueries, previousInfinite };
    },
    onError: (_err, _id, context: any) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(([key, data]: any) => {
          queryClient.setQueryData(key, data);
        });
      }
      if (context?.previousInfinite) {
        context.previousInfinite.forEach(([key, data]: any) => {
          queryClient.setQueryData(key, data);
        });
      }
      toast.error('Failed to delete form — reverted.');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['forms'] });
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_forms'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_forms_infinite'] });
      toast.success('Form moved to bin');
      if (window.location.pathname !== '/forms') {
        navigate('/forms');
      }
    },
  });
}

export function useDuplicateForm() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => formsApi.duplicate(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['forms'] });
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
      toast.success('Form duplicated');
    },
    onError: () => {
      toast.error('Failed to duplicate form');
    },
  });
}

export function useRestoreForm() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => formsApi.restore(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['forms'] });
      queryClient.invalidateQueries({ queryKey: ['forms_infinite'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_forms'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_forms_infinite'] });
      toast.success('Form restored');
    },
    onError: () => {
      toast.error('Failed to restore form');
    },
  });
}

// ─── Add field (temp-ID optimistic) ───────────────────────────────────────────

export function useCreateField(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: Partial<FormField>) => {
      // Exclude temp id from payload sent to backend
      const { id: _, ...payload } = data;
      return formsApi.createField(formId, payload);
    },
    onMutate: async (data) => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);

      const tempId = data.id || `temp-${crypto.randomUUID()}`;
      const currentFields = previous?.fields ?? [];
      const optimisticField: FormField = {
        id: tempId,
        form_id: formId,
        order: currentFields.length,
        page: data.page ?? 0,
        type: data.type!,
        label: data.label ?? '',
        is_required: data.is_required ?? false,
        options: data.options ?? null,
        allow_other: data.allow_other ?? false,
        date_config: data.date_config ?? null,
      };

      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, fields: [...old.fields, optimisticField] };
      });

      return { previous, tempId };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      toast.error('Could not add field — reverted.');
    },
    onSuccess: (serverField, _vars, context: any) => {
      // Swap the temp-ID card with the real one from the server
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return {
          ...old,
          fields: old.fields.map(f => (f.id === context?.tempId ? serverField : f)),
        };
      });
    },
  });
}

// ─── Update field ─────────────────────────────────────────────────────────────

export function useUpdateField(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ fieldId, data }: { fieldId: string; data: Partial<FormField> }) => {
      // Never send a PATCH for a temp ID — the field doesn't exist on the server yet
      if (isTempId(fieldId)) {
        return Promise.resolve(data as FormField);
      }
      return formsApi.updateField(formId, fieldId, data);
    },
    onMutate: async ({ fieldId, data }) => {
      // Never send a PATCH for a temp ID — the field doesn't exist on the server yet
      if (isTempId(fieldId)) return;

      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);
      queryClient.setQueryData<Form>(['form', formId], old => patchField(old, fieldId, data));
      return { previous };
    },
    onError: (err: any, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      const serverMsg = err?.response?.data?.message || err?.response?.data?.detail;
      toast.error(typeof serverMsg === 'string' ? serverMsg : 'Could not save — reverted.');
    },
    // No onSuccess needed: optimistic state already matches server confirmation
  });
}

// ─── Delete field ─────────────────────────────────────────────────────────────

export function useDeleteField(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (fieldId: string) => {
      if (isTempId(fieldId)) {
        return Promise.resolve({ data: { detail: 'Field deleted' } } as any);
      }
      return formsApi.deleteField(formId, fieldId);
    },
    onMutate: async (fieldId) => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, fields: old.fields.filter(f => f.id !== fieldId) };
      });
      return { previous };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      toast.error('Could not delete field — reverted.');
    },
  });
}

// ─── Reorder fields (already optimistic, verified) ───────────────────────────

export function useReorderFields(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: string[] | { fieldIds: string[]; pageUpdates?: Record<string, number> }) => {
      if (Array.isArray(payload)) {
        return formsApi.reorderFields(formId, payload);
      }
      return formsApi.reorderFields(formId, payload.fieldIds, payload.pageUpdates);
    },
    onMutate: async (payload) => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);

      const fieldIds = Array.isArray(payload) ? payload : payload.fieldIds;
      const pageUpdates = Array.isArray(payload) ? undefined : payload.pageUpdates;

      if (previous) {
        const fieldMap = Object.fromEntries(previous.fields.map(f => [f.id, f]));
        const reordered = fieldIds
          .map((id, idx) => {
            const existing = fieldMap[id];
            if (!existing) return null;
            return {
              ...existing,
              order: idx,
              page: pageUpdates && id in pageUpdates ? pageUpdates[id] : existing.page,
            };
          })
          .filter(Boolean) as FormField[];
        queryClient.setQueryData<Form>(['form', formId], { ...previous, fields: reordered });
      }

      return { previous };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      toast.error('Could not reorder fields — reverted.');
    },
    onSuccess: (form) => {
      // Reconcile with server's authoritative order
      queryClient.setQueryData(['form', formId], form);
    },
  });
}

// ─── Logo upload ──────────────────────────────────────────────────────────────

export function useUploadFormLogo(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ file }: { file: File; objectUrl: string }) => {
      const result = await formsApi.uploadLogo(formId, file);
      if (result.url) {
        await formsApi.update(formId, { logo_url: result.url });
      }
      return result;
    },
    onMutate: async ({ objectUrl }) => {
      await queryClient.cancelQueries({ queryKey: ['form', formId] });
      const previous = queryClient.getQueryData<Form>(['form', formId]);
      // Show object URL preview immediately while Cloudinary upload runs
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, logo_url: objectUrl };
      });
      return { previous };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previous) queryClient.setQueryData(['form', formId], context.previous);
      toast.error('Logo upload failed — reverted.');
    },
    onSuccess: (result) => {
      // Swap preview object URL for the real Cloudinary URL
      queryClient.setQueryData<Form>(['form', formId], (old) => {
        if (!old) return old;
        return { ...old, logo_url: result.url ?? old.logo_url };
      });
    },
    onSettled: (_data, _err, vars) => {
      if (vars?.objectUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(vars.objectUrl);
      }
    },
  });
}

// ─── Response mutations ───────────────────────────────────────────────────────

function removeResponsesFromCache(old: FormResponseItem[] | FormResponsesPage | undefined, ids: Set<string>) {
  if (!old) return old;
  if (Array.isArray(old)) {
    return old.filter(r => !ids.has(r.id));
  }
  const nextItems = old.items.filter(r => !ids.has(r.id));
  const removedCount = old.items.length - nextItems.length;
  return {
    items: nextItems,
    total: Math.max(0, old.total - removedCount),
  };
}

function updateResponseInCache(
  old: FormResponseItem[] | FormResponsesPage | undefined,
  updater: (resp: FormResponseItem) => FormResponseItem
) {
  if (!old) return old;
  if (Array.isArray(old)) {
    return old.map(updater);
  }
  return {
    ...old,
    items: old.items.map(updater),
  };
}

export function useDeleteResponse(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (responseId: string) => formsApi.deleteResponse(formId, responseId),
    onMutate: async (responseId) => {
      await queryClient.cancelQueries({ queryKey: ['form_responses', formId] });
      
      const queryCache = queryClient.getQueryCache();
      const matchingQueries = queryCache.findAll({ queryKey: ['form_responses', formId] });
      
      const previousQueries = matchingQueries.map(query => ({
        queryKey: query.queryKey,
        data: query.state.data,
      }));

      const ids = new Set([responseId]);
      matchingQueries.forEach(query => {
        queryClient.setQueryData(query.queryKey, (old: FormResponseItem[] | FormResponsesPage | undefined) =>
          removeResponsesFromCache(old, ids)
        );
      });

      return { previousQueries };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(({ queryKey, data }: any) => {
          queryClient.setQueryData(queryKey, data);
        });
      }
      toast.error('Could not delete response — reverted.');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['form_summary', formId] });
      queryClient.invalidateQueries({ queryKey: ['form', formId] });
      queryClient.invalidateQueries({ queryKey: ['form_responses', formId] });
    },
  });
}

export function useBulkDeleteResponses(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (responseIds: string[]) => formsApi.bulkDeleteResponses(formId, responseIds),
    onMutate: async (responseIds) => {
      const responseIdsSet = new Set(responseIds);
      await queryClient.cancelQueries({ queryKey: ['form_responses', formId] });
      
      const queryCache = queryClient.getQueryCache();
      const matchingQueries = queryCache.findAll({ queryKey: ['form_responses', formId] });
      
      const previousQueries = matchingQueries.map(query => ({
        queryKey: query.queryKey,
        data: query.state.data,
      }));

      matchingQueries.forEach(query => {
        queryClient.setQueryData(query.queryKey, (old: FormResponseItem[] | FormResponsesPage | undefined) =>
          removeResponsesFromCache(old, responseIdsSet)
        );
      });

      return { previousQueries };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(({ queryKey, data }: any) => {
          queryClient.setQueryData(queryKey, data);
        });
      }
      toast.error('Could not delete responses — reverted.');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['form_summary', formId] });
      queryClient.invalidateQueries({ queryKey: ['form', formId] });
      queryClient.invalidateQueries({ queryKey: ['form_responses', formId] });
    },
  });
}

export function useEditResponse(formId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ responseId, answers }: { responseId: string; answers: AnswerIn[] }) =>
      formsApi.editResponse(formId, responseId, answers),
    onMutate: async ({ responseId, answers }) => {
      await queryClient.cancelQueries({ queryKey: ['form_responses', formId] });
      
      const queryCache = queryClient.getQueryCache();
      const matchingQueries = queryCache.findAll({ queryKey: ['form_responses', formId] });
      
      const previousQueries = matchingQueries.map(query => ({
        queryKey: query.queryKey,
        data: query.state.data,
      }));

      matchingQueries.forEach(query => {
        queryClient.setQueryData(query.queryKey, (old: FormResponseItem[] | FormResponsesPage | undefined) =>
          updateResponseInCache(old, (resp) => {
            if (resp.id !== responseId) return resp;

            const updatedAnswers = [...resp.answers];
            for (const ansIn of answers) {
              const idx = updatedAnswers.findIndex(a => a.field_id === ansIn.field_id);
              if (idx !== -1) {
                updatedAnswers[idx] = { ...updatedAnswers[idx], value: ansIn.value };
              } else {
                updatedAnswers.push({ id: `temp-${crypto.randomUUID()}`, field_id: ansIn.field_id, value: ansIn.value });
              }
            }
            return { ...resp, answers: updatedAnswers };
          })
        );
      });

      return { previousQueries };
    },
    onError: (_err, _vars, context: any) => {
      if (context?.previousQueries) {
        context.previousQueries.forEach(({ queryKey, data }: any) => {
          queryClient.setQueryData(queryKey, data);
        });
      }
      toast.error('Failed to save changes — reverted.');
    },
    onSuccess: (updatedResponse) => {
      const queryCache = queryClient.getQueryCache();
      const matchingQueries = queryCache.findAll({ queryKey: ['form_responses', formId] });

      matchingQueries.forEach(query => {
        queryClient.setQueryData(query.queryKey, (old: FormResponseItem[] | FormResponsesPage | undefined) =>
          updateResponseInCache(old, (r) => (r.id === updatedResponse.id ? updatedResponse : r))
        );
      });

      queryClient.invalidateQueries({ queryKey: ['form_summary', formId] });
    },
  });
}


