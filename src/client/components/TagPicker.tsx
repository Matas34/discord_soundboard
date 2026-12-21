import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { createTag, getTags } from '../lib/api';

interface TagPickerProps {
  selectedIds: string[];
  onChange: (tagIds: string[]) => void;
  disabled?: boolean;
}

export function TagPicker({ selectedIds, onChange, disabled = false }: TagPickerProps) {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState('');
  const [search, setSearch] = useState('');

  const tagsQuery = useQuery({
    queryKey: ['tags'],
    queryFn: getTags,
  });

  const createMutation = useMutation({
    mutationFn: (name: string) => createTag(name),
    onSuccess: ({ tag }) => {
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      onChange([...selectedIds, tag.id]);
      setNewName('');
      toast.success(`Created tag “${tag.name}”.`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const tags = tagsQuery.data ?? [];
  const query = search.trim().toLowerCase();
  const filteredTags = (query
    ? tags.filter((tag) => tag.name.toLowerCase().includes(query))
    : [...tags]
  ).sort((a, b) => {
    const aSelected = selectedIds.includes(a.id);
    const bSelected = selectedIds.includes(b.id);
    if (aSelected !== bSelected) return aSelected ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const handleCreate = (): void => {
    const name = newName.trim();
    if (!name || createMutation.isPending) return;
    createMutation.mutate(name);
  };

  return (
    <div>
      {tagsQuery.isLoading ? (
        <p className="text-xs text-slate-400">Loading tags…</p>
      ) : tagsQuery.isError ? (
        <p className="text-xs text-rose-200">Could not load tags.</p>
      ) : tags.length === 0 ? (
        <p className="text-xs text-slate-500">No tags yet. Create one below.</p>
      ) : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a tag…"
              aria-label="Find a tag"
              disabled={disabled}
              className="w-full rounded-lg border border-white/10 bg-white/[0.03] py-1.5 pl-8 pr-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-300/50 disabled:opacity-50"
            />
          </div>
          <div className="mt-2 max-h-48 overflow-y-auto pr-1">
            {filteredTags.length === 0 ? (
              <p className="py-2 text-xs text-slate-500">No tags match your search.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {filteredTags.map((tag) => {
                  const active = selectedIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() =>
                        onChange(
                          active
                            ? selectedIds.filter((id) => id !== tag.id)
                            : [...selectedIds, tag.id],
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition disabled:opacity-50 ${
                        active
                          ? 'border-cyan-300/60 bg-cyan-400/15 text-cyan-100'
                          : 'border-white/15 bg-white/[0.03] text-slate-300 hover:border-cyan-300/40 hover:text-white'
                      }`}
                    >
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <div className="mt-3 flex gap-2">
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
          placeholder="Create a new tag"
          aria-label="New tag name"
          disabled={disabled || createMutation.isPending}
          className="min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-900/80 px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-300/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
        />
        <button
          type="button"
          onClick={handleCreate}
          disabled={disabled || createMutation.isPending || !newName.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {createMutation.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          Add
        </button>
      </div>
    </div>
  );
}
