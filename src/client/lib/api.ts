import type {
  AdminOverview,
  ApiErrorShape,
  ClipSegment,
  ImportSummary,
  MeResponse,
  SoundDraftDto,
  SoundDto,
  SoundLoudness,
  SoundSort,
  SoundWaveform,
  TagDto,
} from '../../shared/types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorShape> | null = null;
  try {
    body = (await response.json()) as Partial<ApiErrorShape>;
  } catch {
    // Ignore non-JSON error bodies.
  }

  return new ApiError(
    response.status,
    body?.error?.code ?? 'REQUEST_FAILED',
    body?.error?.message ?? `Request failed (${response.status}).`,
  );
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const isFormData = options.body instanceof FormData;
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function getMe(): Promise<MeResponse> {
  return apiFetch<MeResponse>('/api/me');
}

export async function getSounds(
  search = '',
  sort: SoundSort = 'newest',
  tagIds: string[] = [],
): Promise<SoundDto[]> {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  params.set('sort', sort);
  if (tagIds.length > 0) params.set('tagIds', tagIds.join(','));
  const result = await apiFetch<{ sounds: SoundDto[] }>(`/api/sounds?${params.toString()}`);
  return result.sounds;
}

export async function getTags(): Promise<TagDto[]> {
  const result = await apiFetch<{ tags: TagDto[] }>('/api/tags');
  return result.tags;
}

export function createTag(name: string): Promise<{ tag: TagDto }> {
  return apiFetch<{ tag: TagDto }>('/api/tags', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export function deleteTag(id: string): Promise<void> {
  return apiFetch<void>(`/api/tags/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function renameTag(id: string, name: string): Promise<{ tag: TagDto }> {
  return apiFetch<{ tag: TagDto }>(`/api/tags/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

export function updateSound(
  id: string,
  input: { name?: string; tagIds?: string[] },
): Promise<{ sound: SoundDto }> {
  return apiFetch<{ sound: SoundDto }>(`/api/sounds/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function renameSound(id: string, name: string): Promise<{ sound: SoundDto }> {
  return updateSound(id, { name });
}

export function deleteSound(id: string): Promise<void> {
  return apiFetch<void>(`/api/sounds/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getAdminOverview(): Promise<AdminOverview> {
  return apiFetch<AdminOverview>('/api/admin/overview');
}

export function importBackup(file: File): Promise<ImportSummary> {
  const body = new FormData();
  body.append('backup', file);
  return apiFetch<ImportSummary>('/api/admin/import', { method: 'POST', body });
}

export function uploadDraft(
  file: File,
  name: string,
  onProgress: (percent: number) => void,
): Promise<SoundDraftDto> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    if (name.trim()) form.append('name', name.trim());
    form.append('file', file, file.name);

    xhr.open('POST', '/api/sounds/drafts');
    xhr.withCredentials = true;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError(0, 'NETWORK_ERROR', 'Could not upload the sound.'));
    };

    xhr.onload = () => {
      interface UploadResponse {
        draft?: SoundDraftDto;
        error?: { code?: string; message?: string };
      }

      let payload: UploadResponse | null = null;
      try {
        payload = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        // Ignore malformed response.
      }

      if (xhr.status >= 200 && xhr.status < 300 && payload?.draft) {
        resolve(payload.draft);
        return;
      }

      reject(
        new ApiError(
          xhr.status,
          payload?.error?.code ?? 'UPLOAD_FAILED',
          payload?.error?.message ?? 'Could not upload the sound.',
        ),
      );
    };

    xhr.send(form);
  });
}

export function getDraftWaveform(id: string, signal?: AbortSignal): Promise<SoundWaveform> {
  return apiFetch<SoundWaveform>(`/api/sounds/drafts/${encodeURIComponent(id)}/waveform`, {
    signal,
  });
}

export function measureDraftLoudness(
  id: string,
  input: { segments: ClipSegment[]; eqGainsDb?: number[] },
  signal?: AbortSignal,
): Promise<SoundLoudness> {
  return apiFetch<SoundLoudness>(
    `/api/sounds/drafts/${encodeURIComponent(id)}/loudness`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    },
  );
}

export function finalizeDraft(
  id: string,
  input: {
    name: string;
    segments: ClipSegment[];
    boostMultiplier?: number;
    eqGainsDb?: number[];
    tagIds?: string[];
  },
): Promise<{ sound: SoundDto }> {
  return apiFetch<{ sound: SoundDto }>(
    `/api/sounds/drafts/${encodeURIComponent(id)}/finalize`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function createEditDraft(soundId: string): Promise<SoundDraftDto> {
  return apiFetch<{ draft: SoundDraftDto }>(
    `/api/sounds/${encodeURIComponent(soundId)}/draft`,
    { method: 'POST' },
  ).then((result) => result.draft);
}

export function updateSoundClip(
  soundId: string,
  input: {
    draftId: string;
    name: string;
    segments: ClipSegment[];
    boostMultiplier?: number;
    eqGainsDb?: number[];
    tagIds?: string[];
  },
): Promise<{ sound: SoundDto }> {
  return apiFetch<{ sound: SoundDto }>(
    `/api/sounds/${encodeURIComponent(soundId)}/update`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function deleteDraft(id: string): Promise<void> {
  return apiFetch<void>(`/api/sounds/drafts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function startDiscordLogin(): void {
  window.location.href = '/api/auth/discord';
}

export async function logout(): Promise<void> {
  await apiFetch<void>('/api/auth/logout', { method: 'POST' });
}
