export type PlayerColor = 'red' | 'green' | 'yellow' | 'blue';

export const PLAYER_COLORS: readonly PlayerColor[] = ['red', 'green', 'yellow', 'blue'] as const;

export const PLAYER_COLOR_META: Record<
  PlayerColor,
  {
    label: string;
    hex: string;
    softBg: string;
    ring: string;
    badge: string;
  }
> = {
  red: {
    label: 'Coral Red',
    hex: '#f95738',
    softBg: 'bg-[#f95738]/15 text-[#ff866e]',
    ring: 'ring-[#f95738]/60',
    badge: 'bg-[#f95738] text-white',
  },
  green: {
    label: 'Emerald',
    hex: '#10b981',
    softBg: 'bg-emerald-500/15 text-emerald-300',
    ring: 'ring-emerald-400/60',
    badge: 'bg-emerald-500 text-slate-950',
  },
  yellow: {
    label: 'Amber Gold',
    hex: '#fbbf24',
    softBg: 'bg-amber-400/15 text-amber-300',
    ring: 'ring-amber-400/60',
    badge: 'bg-amber-400 text-slate-950',
  },
  blue: {
    label: 'Cyan Sky',
    hex: '#06b6d4',
    softBg: 'bg-cyan-500/15 text-cyan-300',
    ring: 'ring-cyan-400/60',
    badge: 'bg-cyan-400 text-slate-950',
  },
};

/**
 * Open game identifier string (e.g. 'ludo', 'skribbl', 'psych').
 * Kept open so new games plug into GameRegistry without modifying core protocol types.
 */
export type GameId = string;

export interface PlayerInfo {
  id: string;
  name: string;
  color: PlayerColor;
  isHost: boolean;
  connected: boolean;
}

export type SessionMode = 'idle' | 'host' | 'guest' | 'local';

export interface ShellHelloMessage {
  kind: 'SHELL_HELLO';
  playerId: string;
  name: string;
}

export interface ShellRosterMessage {
  kind: 'SHELL_ROSTER';
  roomName: string;
  players: PlayerInfo[];
  activeGame: GameId | null;
}

export interface ShellLaunchGameMessage {
  kind: 'SHELL_LAUNCH_GAME';
  gameId: GameId;
  matchId: string;
}

export interface ShellReturnHubMessage {
  kind: 'SHELL_RETURN_HUB';
}

export interface ShellKickMessage {
  kind: 'SHELL_KICK';
  reason: string;
}

export interface GameStateMessage<TState = unknown> {
  kind: 'GAME_STATE';
  gameId: GameId;
  seq: number;
  state: TState;
}

export interface GameActionMessage<TAction = unknown> {
  kind: 'GAME_ACTION';
  gameId: GameId;
  playerId: string;
  action: TAction;
}

/** @deprecated Moved to src/games/skribbl/skribblStream.ts in the Skribbl module migration PR. */
export interface SkribblStrokePoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

/** @deprecated Moved to src/games/skribbl/skribblStream.ts in the Skribbl module migration PR. */
export type GameStreamPayload =
  | {
      type: 'STROKE_SEGMENT';
      strokeId: string;
      color: string;
      size: number;
      from: SkribblStrokePoint;
      to: SkribblStrokePoint;
    }
  | {
      type: 'STROKE_COMMIT';
      strokeId: string;
      color: string;
      size: number;
      points: SkribblStrokePoint[];
    }
  | {
      type: 'CANVAS_CLEAR';
    }
  | {
      type: 'CANVAS_UNDO';
    };

export interface GameStreamMessage<TPayload = unknown> {
  kind: 'GAME_STREAM';
  gameId: GameId;
  senderId: string;
  payload: TPayload;
}

export type WireMessage =
  | ShellHelloMessage
  | ShellRosterMessage
  | ShellLaunchGameMessage
  | ShellReturnHubMessage
  | ShellKickMessage
  | GameStateMessage
  | GameActionMessage
  | GameStreamMessage;

export function encodeMessage(msg: WireMessage): string {
  return JSON.stringify(msg);
}

export function decodeMessage(raw: string): WireMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'kind' in parsed &&
      typeof (parsed as { kind: unknown }).kind === 'string'
    ) {
      return parsed as WireMessage;
    }
    return null;
  } catch {
    return null;
  }
}
