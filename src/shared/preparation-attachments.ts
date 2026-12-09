/** Conversation references only: never mounted into a test environment. */
export const PREPARATION_ATTACHMENT_LIMIT = 4;
export const PREPARATION_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const PREPARATION_ATTACHMENT_TOTAL_BYTES = 4 * 1024 * 1024;
export const PREPARATION_ATTACHMENT_ACCEPT =
  '.png,.jpg,.jpeg,.webp,.txt,.md,.log,.json,.yaml,.yml,.csv';
export type PreparationAttachmentInput = { name: string; data: string };
export type PreparationAttachment = {
  id: string;
  name: string;
  mimeType: string;
  byteSize: number;
  providedAt?: string;
  imageUnsupported?: boolean;
};
