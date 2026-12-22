import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import type { ClipSegment, SoundDraftDto, SoundDto } from '../../shared/types';
import { createEditDraft, deleteDraft, updateSoundClip } from '../lib/api';
import { ClipEditor } from './ClipEditor';
import { Spinner } from './Spinner';

interface EditSoundDialogProps {
  sound: SoundDto;
  onClose: () => void;
  onSaved: (sound: SoundDto) => void;
}

export function EditSoundDialog({ sound, onClose, onSaved }: EditSoundDialogProps) {
  const [draft, setDraft] = useState<SoundDraftDto | null>(null);
  const [tagIds, setTagIds] = useState<string[]>(() =>
    sound.tags.map((tag) => tag.id),
  );
  const [preparing, setPreparing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const draftRef = useRef<SoundDraftDto | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPreparing(true);
    setError(null);
    setDraft(null);

    void createEditDraft(sound.id)
      .then((created) => {
        if (cancelled) {
          void deleteDraft(created.id).catch(() => undefined);
          return;
        }
        draftRef.current = created;
        setDraft(created);
        setPreparing(false);
      })
      .catch((prepareError: unknown) => {
        if (cancelled) return;
        setError(
          prepareError instanceof Error
            ? prepareError.message
            : 'Could not prepare the sound for editing.',
        );
        setPreparing(false);
      });

    return () => {
      cancelled = true;
      const current = draftRef.current;
      if (current) {
        draftRef.current = null;
        void deleteDraft(current.id).catch(() => undefined);
      }
    };
  }, [sound.id, attempt]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  const handleConfirm = async (
    finalName: string,
    segments: ClipSegment[],
    boostMultiplier: number,
    eqGainsDb: number[],
  ): Promise<void> => {
    if (!draft || saving) return;

    setSaving(true);
    setError(null);

    try {
      const { sound: updated } = await updateSoundClip(sound.id, {
        draftId: draft.id,
        name: finalName,
        segments,
        boostMultiplier,
        eqGainsDb,
        tagIds,
      });
      draftRef.current = null;
      toast.success(`Saved “${updated.name}”.`);
      onSaved(updated);
    } catch (saveError) {
      const message =
        saveError instanceof Error ? saveError.message : 'Could not save the changes.';
      setError(message);
      setSaving(false);
      toast.error(message);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-sound-title"
    >
      <div className="glass-panel max-h-[calc(100vh-2rem)] w-full max-w-2xl overflow-y-auto rounded-2xl p-6 shadow-2xl shadow-slate-950/60">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="edit-sound-title" className="text-lg font-semibold text-white">
              Edit sound
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Adjust the clip, name, tags, loudness, or frequency curve. Trimming or cutting
              changes the saved audio directly.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            aria-label="Close edit dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {draft ? (
          <ClipEditor
            key={draft.id}
            draft={draft}
            initialName={sound.name}
            tagIds={tagIds}
            onTagIdsChange={setTagIds}
            busy={saving}
            error={error}
            confirmLabel="Save changes"
            busyLabel="Saving…"
            onCancel={onClose}
            onConfirm={(finalName, segments, boostMultiplier, eqGainsDb) =>
              void handleConfirm(finalName, segments, boostMultiplier, eqGainsDb)
            }
          />
        ) : preparing ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
            <Spinner />
            Preparing clip…
          </div>
        ) : (
          <>
            {error && (
              <p
                role="alert"
                aria-live="polite"
                className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </p>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-sm text-slate-300 transition hover:bg-white/10"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => setAttempt((value) => value + 1)}
                className="rounded-xl bg-gradient-to-r from-cyan-400 to-violet-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:brightness-110"
              >
                Try again
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
