import { initials } from '../lib/format';
import type { UserSummary } from '../../shared/types';

interface AvatarProps {
  user: Pick<UserSummary, 'displayName' | 'avatarUrl'>;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const sizes = {
  sm: 'h-7 w-7 text-[10px]',
  md: 'h-9 w-9 text-xs',
  lg: 'h-12 w-12 text-sm',
};

export function Avatar({ user, size = 'md', className = '' }: AvatarProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 bg-gradient-to-br from-cyan-400/30 to-violet-500/30 font-semibold text-cyan-50 ${sizes[size]} ${className}`}
      title={user.displayName}
    >
      {user.avatarUrl ? (
        <img
          src={user.avatarUrl}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
        />
      ) : (
        initials(user.displayName)
      )}
    </span>
  );
}
