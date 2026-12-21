import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pencil, Plus, Tags, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { createTag, deleteTag, getTags, renameTag } from '../lib/api';

interface TagManagerDialogProps {
  open: boolean;
  onClose: () => void;
}

export function TagManagerDialog({ open, onClose }: TagManagerDialogProps) {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState('');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const tagsQuery = useQuery({
    queryKey: ['tags'],
    queryFn: getTags,
    enabled: open,
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createTag(name),
    onSuccess: ({ tag }) => {
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      setNewName('');
      toast.success(`Created tag “${tag.name}”.`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => renameTag(id, name),
    onSuccess: ({ tag }) => {
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
      setEditingId(null);
      toast.success(`Renamed tag to “${tag.name}”.`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteTag(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      void queryClient.invalidateQueries({ queryKey: ['sounds'] });
      setConfirmingId(null);
      toast.success('Tag deleted.');
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!open) return null;

  const tags = tagsQuery.data ?? [];

  const handleCreate = (): void => {
    const name = newName.trim();
    if (!name || createMutation.isPending) return;
    createMutation.mutate(name);
  };

  const startRename = (id: string, name: string): void => {
    setConfirmingId(null);
    setEditingId(id);
    setEditName(name);
  };

  const submitRename = (id: string): void => {
    const name = editName.trim();
    if (!name || renameMutation.isPending) return;
    renameMutation.mutate({ id, name });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manage-tags-title"
    >
      <div className="glass-panel max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl p-6 shadow-2xl shadow-slate-950/60">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="manage-tags-title" className="flex items-center gap-2 text-lg font-semibold text-white">
              <Tags className="h-4 w-4 text-cyan-300" />
              Manage tags
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Deleting a tag removes it from every sound.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
            aria-label="Close tag manager"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex gap-2">
          <input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handleCreate();
              }
            }}
            maxLength={32}
            placeholder="New tag name"
            aria-label="New tag name"
            disabled={createMutation.isPending}
            className="min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-900/80 px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={handleCreate}
            disabled={createMutation.isPending || !newName.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {createMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Add
          </button>
        </div>

        <div className="mt-5">
          {tagsQuery.isLoading ? (
            <p className="text-xs text-slate-400">Loading tags…</p>
          ) : tagsQuery.isError ? (
            <p className="text-xs text-rose-200">Could not load tags.</p>
          ) : tags.length === 0 ? (
            <p className="text-xs text-slate-500">No tags yet.</p>
          ) : (
            <ul className="space-y-2">
              {tags.map((tag) => (
                <li
                  key={tag.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2"
                >
                  {editingId === tag.id ? (
                    <div className="flex w-full items-center gap-2">
                      <input
                        autoFocus
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            submitRename(tag.id);
                          }
                          if (event.key === 'Escape') setEditingId(null);
                        }}
                        maxLength={32}
                        aria-label={`Rename tag ${tag.name}`}
                        disabled={renameMutation.isPending}
                        className="min-w-0 flex-1 rounded-lg border border-white/15 bg-slate-900 px-2 py-1 text-sm text-white outline-none focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
                      />
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        disabled={renameMutation.isPending}
                        className="rounded-lg px-2 py-1 text-xs text-slate-300 transition hover:bg-white/10 disabled:opacity-40"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => submitRename(tag.id)}
                        disabled={
                          renameMutation.isPending ||
                          !editName.trim() ||
                          editName.trim() === tag.name
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-cyan-400 px-2 py-1 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
                      >
                        {renameMutation.isPending && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        Save
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="truncate text-sm text-slate-200">{tag.name}</span>
                      {confirmingId === tag.id ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-400">Delete tag?</span>
                          <button
                            type="button"
                            onClick={() => setConfirmingId(null)}
                            className="rounded-lg px-2 py-1 text-xs text-slate-300 transition hover:bg-white/10"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMutation.mutate(tag.id)}
                            disabled={deleteMutation.isPending}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-500 px-2 py-1 text-xs font-semibold text-white transition hover:bg-rose-400 disabled:opacity-60"
                          >
                            {deleteMutation.isPending && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            Delete
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startRename(tag.id, tag.name)}
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
                            aria-label={`Rename tag ${tag.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingId(tag.id)}
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-300"
                            aria-label={`Delete tag ${tag.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
