import type { Guild } from 'discord.js';
import {
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { createPcmDecoder, type PcmDecoder } from './audio/decoder';
import { PcmMixer, type MixerStream } from './audio/mixer';
import type { BotLogger, BotPlayResult, UserVoiceChannel } from './types';

export interface BotVoiceManagerOptions {
  maxVoices: number;
  emptyChannelGraceMs: number;
  logger: BotLogger;
}

export interface PlayVoiceInput {
  guild: Guild;
  channel: UserVoiceChannel;
  soundId: string;
  filePath: string;
}

/**
 * Owns the single Discord voice connection and audio player for the bot.
 * One bot can only be connected to one voice channel per guild; once claimed,
 * other channels are rejected until the bot leaves its current channel.
 */
export class BotVoiceManager {
  private readonly mixer: PcmMixer;
  private readonly player: AudioPlayer;
  private connection: VoiceConnection | null = null;
  private claimedChannel: UserVoiceChannel | null = null;
  private connectPromise: Promise<BotPlayResult> | null = null;
  private leaveTimer: NodeJS.Timeout | null = null;
  private activeStream: MixerStream | null = null;
  private destroyed = false;
  private logger: BotLogger;

  constructor(private readonly options: BotVoiceManagerOptions) {
    this.logger = options.logger;
    this.mixer = new PcmMixer(options.maxVoices);
    this.player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });
    this.player.on('error', (error) => {
      this.logger.error(
        { err: error },
        'Discord audio player reported an error',
      );
      const stream = this.activeStream;
      this.activeStream = null;
      if (stream && !stream.destroyed) stream.destroy();
      this.mixer.clear();
    });
  }

  get channel(): UserVoiceChannel | null {
    return this.claimedChannel;
  }

  get activeVoices(): number {
    return this.mixer.activeVoices;
  }

  setLogger(logger: BotLogger): void {
    this.logger = logger;
  }

  async play(input: PlayVoiceInput): Promise<BotPlayResult> {
    if (this.destroyed) {
      return {
        ok: false,
        code: 'BOT_UNAVAILABLE',
        message: 'The Discord bot is shutting down.',
      };
    }

    if (
      this.claimedChannel &&
      this.claimedChannel.id !== input.channel.id
    ) {
      return this.channelConflict(this.claimedChannel);
    }

    if (!this.mixer.hasCapacityFor(input.soundId)) {
      return {
        ok: false,
        code: 'TOO_MANY_SOUNDS',
        message: 'Too many sounds are playing at once. Wait for one to finish.',
      };
    }

    const connectionResult = await this.ensureConnected(
      input.guild,
      input.channel,
    );
    if (!connectionResult.ok) return connectionResult;

    if (!this.claimedChannel || this.claimedChannel.id !== input.channel.id) {
      if (this.claimedChannel) return this.channelConflict(this.claimedChannel);
      return {
        ok: false,
        code: 'BOT_UNAVAILABLE',
        message: 'The Discord bot is not connected to a voice channel.',
      };
    }

    let decoder: PcmDecoder;
    try {
      decoder = createPcmDecoder(input.filePath, this.logger);
    } catch (error) {
      this.logger.warn(
        { err: error, soundId: input.soundId },
        'Could not create ffmpeg decoder for Discord playback',
      );
      return {
        ok: false,
        code: 'SOUND_PLAY_FAILED',
        message: 'Could not start playback of that sound.',
      };
    }

    const added = this.mixer.addVoice(input.soundId, decoder);
    if (!added.ok) {
      decoder.stop();
      return {
        ok: false,
        code: 'TOO_MANY_SOUNDS',
        message: 'Too many sounds are playing at once. Wait for one to finish.',
      };
    }

    if (!this.ensureAudioStream()) {
      this.mixer.removeVoice(input.soundId);
      return {
        ok: false,
        code: 'SOUND_PLAY_FAILED',
        message: 'Could not start playback of that sound.',
      };
    }
    return { ok: true };
  }

  stopSound(soundId: string): void {
    this.mixer.removeVoice(soundId);
  }

  stopAll(): void {
    this.stopAudio();
  }

  /**
   * Called by the Discord client when voice-state changes happen. If the bot's
   * claimed channel currently has no human listeners, schedule a graceful
   * leave; cancel any pending leave when a human is present again.
   */
  handleChannelPopulation(empty: boolean): void {
    if (!this.claimedChannel || !this.connection) return;

    if (!empty) {
      this.clearLeaveTimer();
      return;
    }

    if (this.leaveTimer) return;

    this.leaveTimer = setTimeout(() => {
      this.leaveTimer = null;
      if (!this.claimedChannel || !this.connection) return;
      const channel = this.claimedChannel;
      this.logger.info(
        { channelId: channel.id, channelName: channel.name },
        'Discord bot leaving empty voice channel',
      );
      this.handleConnectionLost(this.connection);
    }, this.options.emptyChannelGraceMs);
    this.leaveTimer.unref?.();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearLeaveTimer();
    const connection = this.connection;
    this.connection = null;
    this.claimedChannel = null;
    this.stopAudio();
    if (connection) {
      try {
        connection.destroy();
      } catch {
        // Ignore errors while shutting down.
      }
    }
  }

  private channelConflict(channel: UserVoiceChannel): BotPlayResult {
    return {
      ok: false,
      code: 'BOT_IN_OTHER_CHANNEL',
      message: `The bot is currently playing in #${channel.name}. Join that channel or wait for it to leave.`,
    };
  }

  private async ensureConnected(
    guild: Guild,
    channel: UserVoiceChannel,
  ): Promise<BotPlayResult> {
    if (this.connectPromise) {
      const result = await this.connectPromise;
      if (!result.ok) return result;
      if (this.claimedChannel?.id !== channel.id && this.claimedChannel) {
        return this.channelConflict(this.claimedChannel);
      }
      return { ok: true };
    }

    if (this.claimedChannel && this.claimedChannel.id !== channel.id) {
      return this.channelConflict(this.claimedChannel);
    }

    if (
      this.connection &&
      this.connection.state.status === VoiceConnectionStatus.Ready &&
      this.claimedChannel?.id === channel.id
    ) {
      return { ok: true };
    }

    // A connection that is not ready and not currently joining is stale.
    if (this.connection) {
      this.handleConnectionLost(this.connection);
    }

    this.claimedChannel = channel;
    this.clearLeaveTimer();

    const promise = this.connect(guild, channel);
    this.connectPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.connectPromise === promise) this.connectPromise = null;
    }
  }

  private async connect(
    guild: Guild,
    channel: UserVoiceChannel,
  ): Promise<BotPlayResult> {
    let connection: VoiceConnection | null = null;

    try {
      connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
      });
      this.connection = connection;
      this.attachConnectionListeners(connection);

      await entersState(connection, VoiceConnectionStatus.Ready, 10_000);

      if (this.destroyed || this.connection !== connection) {
        if (this.connection === connection) {
          this.connection = null;
          this.claimedChannel = null;
        }
        try {
          connection.destroy();
        } catch {
          // Ignore cleanup errors.
        }
        return {
          ok: false,
          code: 'BOT_UNAVAILABLE',
          message: 'The Discord bot is not available right now.',
        };
      }

      connection.subscribe(this.player);
      this.logger.info(
        {
          guildId: guild.id,
          channelId: channel.id,
          channelName: channel.name,
        },
        'Discord bot joined voice channel',
      );
      return { ok: true };
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          guildId: guild.id,
          channelId: channel.id,
          channelName: channel.name,
        },
        'Discord bot could not join voice channel',
      );

      if (connection) {
        if (this.connection === connection) {
          this.connection = null;
          this.claimedChannel = null;
        }
        try {
          connection.destroy();
        } catch {
          // Ignore cleanup errors.
        }
      } else if (this.claimedChannel?.id === channel.id) {
        this.claimedChannel = null;
      }

      return {
        ok: false,
        code: 'BOT_JOIN_FAILED',
        message:
          'Could not join your voice channel. Check that the bot can view the channel and has Connect and Speak permissions.',
      };
    }
  }

  private attachConnectionListeners(connection: VoiceConnection): void {
    connection.on('stateChange', (oldState, newState) => {
      if (newState.status === VoiceConnectionStatus.Disconnected) {
        void this.tryReconnect(connection);
      } else if (newState.status === VoiceConnectionStatus.Destroyed) {
        if (this.connection === connection) {
          this.handleConnectionLost(connection);
        }
      }
    });
    connection.on('error', (error) => {
      this.logger.warn(
        { err: error },
        'Discord voice connection reported an error',
      );
    });
  }

  private async tryReconnect(connection: VoiceConnection): Promise<void> {
    if (this.connection !== connection) return;
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      if (this.connection === connection) {
        this.handleConnectionLost(connection);
      }
    }
  }

  private handleConnectionLost(connection: VoiceConnection | null): void {
    if (connection && this.connection !== connection) return;

    if (this.connection === connection) {
      this.connection = null;
      this.claimedChannel = null;
      this.clearLeaveTimer();
    }

    this.stopAudio();
    if (connection) {
      try {
        connection.destroy();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  private ensureAudioStream(): boolean {
    if (
      this.activeStream &&
      !this.activeStream.isFinished &&
      !this.activeStream.destroyed
    ) {
      return true;
    }

    const stream = this.mixer.createStream();
    this.activeStream = stream;

    const clear = (): void => {
      if (this.activeStream === stream) this.activeStream = null;
    };
    stream.once('end', clear);
    stream.once('close', clear);
    stream.once('error', (error) => {
      this.logger.warn({ err: error }, 'Discord mixer stream error');
      clear();
    });

    try {
      const resource = createAudioResource(stream, {
        inputType: StreamType.Raw,
      });
      this.player.play(resource);
      return true;
    } catch (error) {
      this.logger.error(
        { err: error },
        'Could not start Discord audio player',
      );
      clear();
      if (!stream.destroyed) stream.destroy();
      return false;
    }
  }

  private stopAudio(): void {
    this.mixer.clear();
    const stream = this.activeStream;
    this.activeStream = null;
    if (stream && !stream.destroyed) {
      stream.destroy();
    }
    try {
      this.player.stop(true);
    } catch {
      // Ignore stop errors.
    }
  }

  private clearLeaveTimer(): void {
    if (this.leaveTimer) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
    }
  }
}
