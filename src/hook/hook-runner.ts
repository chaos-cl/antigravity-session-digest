import { indexSingleConversation } from '../core/store.js';

interface HookPayload {
  conversationId?: string;
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  workspacePaths?: string[];
  hookEventName?: string;
}

async function main() {
  const raw = process.env.SESSION_DIGEST_HOOK_PAYLOAD || '';
  if (!raw.trim()) return;

  let payload: HookPayload;
  try {
    payload = JSON.parse(raw) as HookPayload;
  } catch {
    return;
  }

  const conversationId = payload.conversationId;
  if (!conversationId) return;

  await indexSingleConversation(conversationId);
}

main().catch(() => {
  // Never fail noisy in background hook
  process.exit(0);
});
