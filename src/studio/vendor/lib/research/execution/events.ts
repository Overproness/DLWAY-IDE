import { z } from 'zod';
export const runEventSchema = z.object({ schemaVersion: z.literal(1), runId: z.string().max(160), sequence: z.number().int().positive(), type: z.string().max(80) }).passthrough();
export class RunEventReader {
  private pending = '';
  private sequence = 0;
  constructor(private runId: string, private receive: (event: z.infer<typeof runEventSchema>) => void) {}
  write(text: string) {
    this.pending += text;
    if (this.pending.length > 1024 * 1024) throw new Error('Runtime event exceeds 1 MiB.');
    const lines = this.pending.split('\n'); this.pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('DLWAY_RESEARCH_EVENT ')) continue;
      const event = runEventSchema.parse(JSON.parse(line.slice(21)));
      if (event.runId !== this.runId) throw new Error('Runtime event run identity mismatch.');
      if (event.sequence <= this.sequence) continue;
      this.sequence = event.sequence; this.receive(event);
    }
  }
}
