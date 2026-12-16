import { useQuery } from '@tanstack/react-query';
import { ApiError, getMe } from '../lib/api';
import type { MeResponse } from '../../shared/types';

export function useAuth() {
  return useQuery<MeResponse | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await getMe();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}
