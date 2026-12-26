import {
  useQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  keepPreviousData,
  type InfiniteData,
} from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { notesApi } from '../services/api';
import toast from 'react-hot-toast';
import type { Category, Note, NoteListItem } from '../types';

export const NOTES_PAGE_SIZE = 20;
export const BIN_NOTES_PAGE_SIZE = 30;

export interface NotesListPageData {
  items: NoteListItem[];
  total: number;
}

function mapInfiniteNotes(
  old: InfiniteData<NoteListItem[]> | undefined,
  updater: (items: NoteListItem[]) => NoteListItem[]
): InfiniteData<NoteListItem[]> | undefined {
  if (!old) return old;
  return {
    ...old,
    pages: old.pages.map(updater),
  };
}

function mapInfiniteNotesPage(
  old: InfiniteData<NotesListPageData> | undefined,
  updater: (items: NoteListItem[]) => NoteListItem[]
): InfiniteData<NotesListPageData> | undefined {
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

export function useNotes(category?: Category, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['notes', category],
    queryFn: () => notesApi.list(category, { limit: NOTES_PAGE_SIZE, offset: 0 }),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}

export function useInfiniteNotes(
  category?: Category,
  params?: { q?: string; sort?: string; pageSize?: number }
) {
  const pageSize = params?.pageSize ?? NOTES_PAGE_SIZE;
  const q = params?.q?.trim() || undefined;
  const sort = params?.sort || 'updated_at';

  return useInfiniteQuery({
    queryKey: ['notes_infinite', category ?? 'all', q || '', sort],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      notesApi.listPage(category, { limit: pageSize, offset: pageParam, q, sort }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.items.length < pageSize) return undefined;
      const loaded = allPages.reduce((sum, page) => sum + page.items.length, 0);
      if (loaded >= lastPage.total) return undefined;
      return loaded;
    },
    placeholderData: keepPreviousData,
  });
}

export function useDeletedNotes() {
  return useQuery({
    queryKey: ['deleted_entries'],
    queryFn: () => notesApi.listDeleted({ limit: BIN_NOTES_PAGE_SIZE, offset: 0 }),
  });
}

export function useInfiniteDeletedNotes(pageSize = BIN_NOTES_PAGE_SIZE) {
  return useInfiniteQuery({
    queryKey: ['deleted_notes_infinite'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => notesApi.listDeleted({ limit: pageSize, offset: pageParam }),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.length < pageSize) return undefined;
      return allPages.reduce((sum, page) => sum + page.length, 0);
    },
  });
}

export function useNote(id: string) {
  return useQuery({
    queryKey: ['note', id],
    queryFn: () => notesApi.get(id),
    enabled: !!id,
  });
}

export function useCreateNote() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useMutation({
    mutationFn: (category: Category) => notesApi.create(category),
    onSuccess: (note) => {
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      queryClient.invalidateQueries({ queryKey: ['notes_infinite'] });
      navigate(`/editor/${note.id}`, { state: { isNew: true } });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to create note');
    },
  });
}

export function usePatchNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Note> }) => notesApi.patch(id, data),
    onSuccess: (updatedNote, variables) => {
      if (updatedNote) {
        queryClient.setQueryData(['note', variables.id], updatedNote);
        const patchItem = (item: NoteListItem): NoteListItem =>
          item.id === variables.id
            ? {
                ...item,
                title: updatedNote.title ?? item.title,
                category: updatedNote.category ?? item.category,
                content_text: updatedNote.content_text ?? item.content_text,
                word_count: updatedNote.word_count ?? item.word_count,
                updated_at: updatedNote.updated_at ?? item.updated_at,
              }
            : item;

        queryClient.setQueriesData<NoteListItem[]>({ queryKey: ['notes'] }, (old) =>
          old ? old.map(patchItem) : old
        );
        queryClient.setQueriesData<InfiniteData<NotesListPageData>>(
          { queryKey: ['notes_infinite'] },
          (old) => mapInfiniteNotesPage(old, (items) => items.map(patchItem))
        );
      }
    },
  });
}

export function useUpdateNoteCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, category }: { id: string; category: Category }) =>
      notesApi.updateCategory(id, category),
    onSuccess: (updatedNote, variables) => {
      queryClient.setQueryData(['note', variables.id], updatedNote);
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      queryClient.invalidateQueries({ queryKey: ['notes_infinite'] });
      toast.success('Category updated');
    },
    onError: () => {
      toast.error('Failed to update category');
    },
  });
}

export function useDeleteNote() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useMutation({
    mutationFn: async (id: string) => notesApi.delete(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['notes'] });
      await queryClient.cancelQueries({ queryKey: ['notes_infinite'] });
      const previousNotes = queryClient.getQueriesData<NoteListItem[]>({ queryKey: ['notes'] });
      const previousInfinite = queryClient.getQueriesData<InfiniteData<NotesListPageData>>({
        queryKey: ['notes_infinite'],
      });

      queryClient.setQueriesData<NoteListItem[]>({ queryKey: ['notes'] }, (old) =>
        old?.filter(note => note.id !== id)
      );
      queryClient.setQueriesData<InfiniteData<NotesListPageData>>(
        { queryKey: ['notes_infinite'] },
        (old) => mapInfiniteNotesPage(old, (items) => items.filter(note => note.id !== id))
      );

      return { previousNotes, previousInfinite };
    },
    onError: (_err, _id, context) => {
      context?.previousNotes.forEach(([key, data]) => queryClient.setQueryData(key, data));
      context?.previousInfinite.forEach(([key, data]) => queryClient.setQueryData(key, data));
      toast.error('Failed to delete note');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      queryClient.invalidateQueries({ queryKey: ['notes_infinite'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_entries'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_notes_infinite'] });
      toast.success('Note moved to bin');
      if (window.location.pathname !== '/feed') {
        navigate('/feed');
      }
    },
  });
}

export function useShareNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, is_public }: { id: string; is_public: boolean }) =>
      notesApi.share(id, is_public),
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: ['note', variables.id] });
      const previousNote = queryClient.getQueryData(['note', variables.id]);

      queryClient.setQueryData(['note', variables.id], (old: Note | undefined) => {
        if (!old) return old;
        return { ...old, is_public: variables.is_public };
      });

      return { previousNote };
    },
    onError: (_err, variables, context) => {
      if (context?.previousNote) {
        queryClient.setQueryData(['note', variables.id], context.previousNote);
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['note', variables.id] });
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      queryClient.invalidateQueries({ queryKey: ['notes_infinite'] });
    },
  });
}

export function useRestoreNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => notesApi.restore(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['deleted_entries'] });
      await queryClient.cancelQueries({ queryKey: ['deleted_notes_infinite'] });
      const previousDeleted = queryClient.getQueryData(['deleted_entries']);
      const previousInfinite = queryClient.getQueriesData<InfiniteData<NoteListItem[]>>({
        queryKey: ['deleted_notes_infinite'],
      });

      queryClient.setQueryData(['deleted_entries'], (old: NoteListItem[] | undefined) =>
        old?.filter(note => note.id !== id)
      );
      queryClient.setQueriesData<InfiniteData<NoteListItem[]>>(
        { queryKey: ['deleted_notes_infinite'] },
        (old) => mapInfiniteNotes(old, (items) => items.filter(note => note.id !== id))
      );

      return { previousDeleted, previousInfinite };
    },
    onError: (_err, _id, context) => {
      if (context?.previousDeleted) {
        queryClient.setQueryData(['deleted_entries'], context.previousDeleted);
      }
      context?.previousInfinite.forEach(([key, data]) => queryClient.setQueryData(key, data));
      toast.error('Failed to restore note');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      queryClient.invalidateQueries({ queryKey: ['notes_infinite'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_entries'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_notes_infinite'] });
      toast.success('Note restored');
    },
  });
}

export function usePermanentDeleteNote() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => notesApi.permanentDelete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deleted_entries'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_notes_infinite'] });
      toast.success('Note permanently deleted');
    },
    onError: () => {
      toast.error('Failed to permanently delete note');
    },
  });
}

export function useEmptyNotesBin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => notesApi.emptyBin(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deleted_entries'] });
      queryClient.invalidateQueries({ queryKey: ['deleted_notes_infinite'] });
      toast.success('Notes bin emptied');
    },
    onError: () => {
      toast.error('Failed to empty notes bin');
    },
  });
}
