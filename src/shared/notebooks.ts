import { z } from 'zod';
export const notebookConnectSchema = z.object({
  provider: z.enum(['Notability', 'Goodnotes']),
  folder: z.string().min(1).max(2000),
  file: z.string().min(1).max(1000),
  courseId: z.number().int().positive(),
  consent: z.literal(true),
});
export const notebookUpdateSchema = z.object({ courseId: z.number().int().positive().optional(), automatic: z.boolean().optional() });
export interface ConnectedNotebook {
  id: string; provider: 'Notability' | 'Goodnotes'; folder: string; file: string;
  courseId: number; automatic: boolean; documentId: number | null;
  hash: string; lastSync: string | null; lastChecked: string | null; error: string;
}
