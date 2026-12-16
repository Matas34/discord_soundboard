import { badGateway, unauthorized } from '../http/errors';
import type { AppConfig } from '../config';

const DISCORD_API = 'https://discord.com/api/v10';
const DISCORD_TOKEN_URL = 'https://discord.com/api/oauth2/token';
const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';

export interface DiscordUser {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

interface GuildMemberResponse {
  user?: { id: string };
  roles?: string[];
}

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(15_000);
}

export function buildAuthorizeUrl(config: AppConfig, state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.discordClientId,
    scope: 'identify guilds.members.read',
    state,
    redirect_uri: config.discordRedirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return `${DISCORD_AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCode(
  config: AppConfig,
  code: string,
  codeVerifier: string,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.discordRedirectUri,
    code_verifier: codeVerifier,
    client_id: config.discordClientId,
    client_secret: config.discordClientSecret,
  });

  const response = await fetch(DISCORD_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: timeoutSignal(),
  });

  if (!response.ok) {
    throw badGateway('Discord rejected the authentication code.');
  }

  const token = (await response.json()) as Partial<TokenResponse>;
  if (!token.access_token) {
    throw badGateway('Discord did not return an access token.');
  }

  return token.access_token;
}

export async function fetchDiscordUser(accessToken: string): Promise<DiscordUser> {
  const response = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: timeoutSignal(),
  });

  if (response.status === 401) {
    throw unauthorized('Discord session expired.');
  }

  if (!response.ok) {
    throw badGateway('Could not load your Discord profile.');
  }

  const user = (await response.json()) as Partial<DiscordUser>;
  if (!user.id || !user.username) {
    throw badGateway('Discord returned an invalid user profile.');
  }

  return {
    id: user.id,
    username: user.username,
    global_name: user.global_name ?? null,
    avatar: user.avatar ?? null,
  };
}

export async function isGuildMember(
  accessToken: string,
  guildId: string,
): Promise<boolean> {
  const response = await fetch(`${DISCORD_API}/users/@me/guilds/${guildId}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: timeoutSignal(),
  });

  if (response.status === 404 || response.status === 403) {
    return false;
  }

  if (!response.ok) {
    throw badGateway('Could not verify your Discord server membership.');
  }

  const member = (await response.json()) as GuildMemberResponse;
  return Boolean(member.user?.id);
}
