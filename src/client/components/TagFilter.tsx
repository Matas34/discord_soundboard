import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { TagDto } from '../../shared/types';

interface TagFilterProps {
  tags: TagDto[];
  selectedTagIds: string[];
  onChange: (tagIds: string[]) => void;
}

export function TagFilter({ tags, selectedTagIds, onChange }: TagFilterProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const selectedTags = tags.filter((tag) => selectedTagIds.includes(tag.id));
  const label =
    selectedTags.length === 0
      ? 'All tags'
      : selectedTags.length === 1
        ? (selectedTags[0]?.name ?? 'All tags')
        : `${selectedTags.length} tags`;

  const query = search.trim().toLowerCase();
  const filtered = query
    ? tags.filter((tag) => tag.name.toLowerCase().includes(query))
    : tags;

  const toggle = (tagId: string): void => {
    onChange(
      selectedTagIds.includes(tagId)
        ? selectedTagIds.filter((id) => id !== tagId)
        : [...selectedTagIds, tagId],
    );
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex min-w-36 items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-200 transition hover:border-cyan-300/40 hover:text-white"
      >
        <span className="truncate">{label}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-10 z-30 w-64 overflow-hidden rounded-xl border border-white/10 bg-slate-900 shadow-xl shadow-slate-950/60">
          <div className="relative border-b border-white/10 p-2">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a tag…"
              aria-label="Find a tag"
              className="w-full rounded-lg border border-white/10 bg-white/[0.03] py-1.5 pl-8 pr-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-300/50"
            />
          </div>

          <div
            className="max-h-64 overflow-y-auto py-1"
            role="listbox"
            aria-multiselectable="true"
          >
            <button
              type="button"
              role="option"
              aria-selected={selectedTagIds.length === 0}
              onClick={() => {
                onChange([]);
                setOpen(false);
              }}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition hover:bg-white/10 ${
                selectedTagIds.length === 0 ? 'text-cyan-100' : 'text-slate-300'
              }`}
            >
              <span className="flex-1">All tags</span>
              {selectedTagIds.length === 0 && <Check className="h-3.5 w-3.5" />}
            </button>

            {filtered.length === 0 ? (
              <p className="px-3 py-2 text-xs text-slate-500">No tags found.</p>
            ) : (
              filtered.map((tag) => {
                const active = selectedTagIds.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => toggle(tag.id)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition hover:bg-white/10 ${
                      active ? 'text-cyan-100' : 'text-slate-300'
                    }`}
                  >
                    <span className="flex-1 truncate">{tag.name}</span>
                    {active && <Check className="h-3.5 w-3.5" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
