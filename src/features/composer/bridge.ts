import { z } from 'zod';

export const COMPOSER_PROTOCOL_VERSION = 1;
export const MAX_MIDI_BYTES = 32 * 1024 * 1024;

const midiBytes = z.array(z.number().int().min(0).max(255)).max(MAX_MIDI_BYTES);
const envelope = z.object({ version: z.literal(COMPOSER_PROTOCOL_VERSION), type: z.string() }).passthrough();

export const ComposerInboundSchema = z.discriminatedUnion('type', [
  z.object({ version: z.literal(COMPOSER_PROTOCOL_VERSION), type: z.literal('READY') }).strict(),
  envelope.extend({ type: z.literal('DOCUMENT_CHANGED') }),
  envelope.extend({ type: z.literal('EXPORT_MIDI'), filename: z.string().min(1).max(255), bytes: midiBytes }),
  envelope.extend({ type: z.literal('EXPORT_ERROR'), message: z.string().max(2000) }),
  envelope.extend({ type: z.literal('SAVE_REQUEST'), filename: z.string().min(1).max(255), bytes: midiBytes }),
  envelope.extend({ type: z.literal('CLOSE_REQUEST') }),
]);

export type ComposerInbound = z.infer<typeof ComposerInboundSchema>;

export function deriveComposerOrigin(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('Invalid Composer server origin');
  }
  return url.origin;
}

export function validateComposerSchema(value: unknown): ComposerInbound | null {
  const parsed = ComposerInboundSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ComposerMessageDecision = { message: ComposerInbound } | { reason: 'wrong-source' | 'wrong-origin' | 'wrong-version' | 'invalid-schema' };

export function decideComposerMessage(value: unknown, origin: string, expectedOrigin: string, sourceValid: boolean): ComposerMessageDecision {
  if (!sourceValid) return { reason: 'wrong-source' };
  if (origin !== expectedOrigin) return { reason: 'wrong-origin' };
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== COMPOSER_PROTOCOL_VERSION) return { reason: 'wrong-version' };
  const message = validateComposerSchema(value);
  return message ? { message } : { reason: 'invalid-schema' };
}

export function parseComposerMessage(value: unknown, origin: string, expectedOrigin: string, sourceValid = true): ComposerInbound | null {
  const decision = decideComposerMessage(value, origin, expectedOrigin, sourceValid);
  return 'message' in decision ? decision.message : null;
}
