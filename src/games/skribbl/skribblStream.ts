/**
 * Normalized 2D canvas coordinate (0..1 on both axes) independent of device viewport DPI.
 */
export interface SkribblStrokePoint {
  x: number;
  y: number;
}

/**
 * High-frequency ephemeral canvas stream payloads transmitted over the `fast`
 * unreliable DataChannel (with `STROKE_COMMIT` ensuring final stroke fidelity).
 */
export type SkribblStreamPayload =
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
