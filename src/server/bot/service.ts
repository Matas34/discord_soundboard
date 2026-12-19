import { Client, Events, GatewayIntentBits } from 'discord.js';
import type { AppConfig } from '../config';
import { BotVoiceManager } from './voice';
import type {
  BotLogger,
  BotPlayInput,
  BotPlayResult,
  BotStatus,
  UserVoiceChannel,
} from './types';

export interface BotService {
  readonly enabled: boolean;
  start(logger: BotLogger): void;
  isReady(): boolean;
  getStatus(): BotStatus;
  getUserVoiceChannel(userId: string): UserVoiceChannel | null;
  playSound(input: BotPlayInput): Promise<BotPlayResult>;
  stopSound(soundId: string): void;
  stopAll(): void;
  destroy(): void;
}

export class DisabledBotService implements BotService {
  readonly enabled = false;

  start(_logger: BotLogger): void {
    // Discord bot is not configured.
  }

  isReady(): boolean {
    return false;
  }

  getStatus(): BotStatus {
    return {
      enabled: false,
      ready: false,
      channelId: null,
      channelName: null,
      activeVoices: 0,
    };
  }

  getUserVoiceChannel(_userId: string): UserVoiceChannel | null {
    return null;
  }

  async playSound(_input: BotPlayInput): Promise<BotPlayResult> {
    return {
      ok: false,
      code: 'BOT_DISABLED',
      message: 'Discord playback is not configured.',
    };
  }

  stopSound(_soundId: string): void {}
  stopAll(): void {}
  destroy(): void {}
}

export class DiscordBotService implements BotService {
  readonly enabled = true;
  private client: Client | null = null;
  private logger: BotLogger | null = null;
  private readonly voice: BotVoiceManager;

  constructor(private readonly config: AppConfig) {
    this.voice = new BotVoiceManager({
      maxVoices: config.botMaxVoices,
      emptyChannelGraceMs: config.botEmptyChannelGraceSeconds * 1000,
      logger: consoleLogger(),
    });
  }

  start(logger: BotLogger): void {
    if (this.client || !this.config.discordBotToken) return;
    this.logger = logger;
    this.voice.setLogger(logger);

    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
    this.client = client;

    client.on(Events.Error, (error) => {
      this.log().error({ err: error }, 'Discord client error');
    });
    client.on(Events.Warn, (message) => {
      this.log().warn({ message }, 'Discord client warning');
    });
    client.once(Events.ClientReady, () => {
      const guild = client.guilds.cache.get(this.config.allowedGuildId);
      if (!guild) {
        this.log().warn(
          { guildId: this.config.allowedGuildId },
          'Discord bot is not in the allowed guild; voice playback will be unavailable',
        );
        return;
      }
      this.log().info(
        {
          userId: client.user?.id,
          guildId: guild.id,
          guildName: guild.name,
        },
        'Discord bot connected',
      );
    });
    client.on(Events.VoiceStateUpdate, () => {
      this.refreshChannelPopulation();
    });

    void client.login(this.config.discordBotToken).catch((error) => {
      this.log().error({ err: error }, 'Discord bot login failed');
    });
  }

  isReady(): boolean {
    return this.client?.isReady() ?? false;
  }

  getStatus(): BotStatus {
    const channel = this.voice.channel;
    return {
      enabled: true,
      ready: this.isReady(),
      channelId: channel?.id ?? null,
      channelName: channel?.name ?? null,
      activeVoices: this.voice.activeVoices,
    };
  }

  getUserVoiceChannel(userId: string): UserVoiceChannel | null {
    if (!this.client?.isReady()) return null;
    const guild = this.client.guilds.cache.get(this.config.allowedGuildId);
    if (!guild) return null;

    const voiceState = guild.voiceStates.cache.get(userId);
    if (!voiceState?.channelId) return null;

    const channel = guild.channels.cache.get(voiceState.channelId);
    return {
      id: voiceState.channelId,
      name: channel && 'name' in channel ? channel.name : 'voice channel',
    };
  }

  async playSound(input: BotPlayInput): Promise<BotPlayResult> {
    if (!this.client?.isReady()) {
      return {
        ok: false,
        code: 'BOT_UNAVAILABLE',
        message: 'The Discord bot is not connected yet.',
      };
    }

    const guild = this.client.guilds.cache.get(this.config.allowedGuildId);
    if (!guild) {
      return {
        ok: false,
        code: 'BOT_NOT_IN_GUILD',
        message: 'The Discord bot is not a member of the server.',
      };
    }

    const channel = this.getUserVoiceChannel(input.userId);
    if (!channel) {
      return {
        ok: false,
        code: 'NOT_IN_VOICE_CHANNEL',
        message: 'Join a Discord voice channel first.',
      };
    }

    return this.voice.play({
      guild,
      channel,
      soundId: input.soundId,
      filePath: input.filePath,
    });
  }

  stopSound(soundId: string): void {
    this.voice.stopSound(soundId);
  }

  stopAll(): void {
    this.voice.stopAll();
  }

  destroy(): void {
    this.voice.destroy();
    const client = this.client;
    this.client = null;
    this.logger = null;
    if (client) {
      client.destroy();
    }
  }

  private refreshChannelPopulation(): void {
    const claimed = this.voice.channel;
    if (!claimed || !this.client?.isReady()) return;

    const guild = this.client.guilds.cache.get(this.config.allowedGuildId);
    if (!guild) return;

    const botId = this.client.user?.id;
    let hasHuman = false;
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId === claimed.id && state.id !== botId) {
        hasHuman = true;
        break;
      }
    }
    this.voice.handleChannelPopulation(!hasHuman);
  }

  private log(): BotLogger {
    return this.logger ?? consoleLogger();
  }
}

export function createBotService(config: AppConfig): BotService {
  if (!config.discordBotToken) return new DisabledBotService();
  return new DiscordBotService(config);
}

function consoleLogger(): BotLogger {
  return {
    info: (meta, message) => console.log(message, meta),
    warn: (meta, message) => console.warn(message, meta),
    error: (meta, message) => console.error(message, meta),
  };
}
