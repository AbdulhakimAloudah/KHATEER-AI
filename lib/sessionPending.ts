import type { KhateerMessage } from './repository';

const batchPrefix = 'khateer.assistant.pending.';
const questionPrefix = 'khateer.assistant.questions.';
const searchPrefix = 'khateer.assistant.search.';
export const directPendingPrefix = 'khateer.direct.pending.';
export const directPendingKey = (id: string) => directPendingPrefix + id;

export const batchStorageKey = (id: string) => batchPrefix + id;
const questionStorageKey = (id: string) => questionPrefix + id;
const searchSessionPrefix = (id: string) => searchPrefix + id + '.';
export const questionSearchKey = (id: string, question: string) => searchSessionPrefix(id) + question;

export function pendingQuestions(id: string): KhateerMessage[] {
  return JSON.parse(localStorage.getItem(questionStorageKey(id)) ?? '[]');
}

export function storePendingQuestions(id: string, messages: KhateerMessage[]) {
  const key = questionStorageKey(id);
  if (messages.length) localStorage.setItem(key, JSON.stringify(messages));
  else localStorage.removeItem(key);
}

function storageKeys() {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

export function pendingSessionIds() {
  const ids = new Set<string>();
  for (const key of storageKeys()) {
    if (key.startsWith(batchPrefix)) ids.add(key.slice(batchPrefix.length));
    if (key.startsWith(questionPrefix)) ids.add(key.slice(questionPrefix.length));
    if (key.startsWith(searchPrefix)) ids.add(key.slice(searchPrefix.length).split('.')[0]);
    if (key.startsWith(directPendingPrefix)) ids.add(key.slice(directPendingPrefix.length));
  }
  return ids;
}

function journalKey(owner: string) { return 'khateer.assistant.deletePending.' + owner; }

export function deletionJournal(owner: string): string[] {
  return JSON.parse(localStorage.getItem(journalKey(owner)) ?? '[]');
}

export function rememberDeletion(owner: string, ids: string[]) {
  if (ids.length > 0) localStorage.setItem(journalKey(owner), JSON.stringify([...new Set([...deletionJournal(owner), ...ids])]));
}

export function clearDeletedSessions(owner: string, ids: string[]) {
  if (!ids.length) return;
  const removed = new Set(ids);
  const searchKeys = storageKeys().filter((key) => key.startsWith(searchPrefix));
  for (const id of removed) {
    localStorage.removeItem(batchStorageKey(id));
    localStorage.removeItem(questionStorageKey(id));
    localStorage.removeItem(directPendingKey(id));
  }
  for (const key of searchKeys) {
    if (removed.has(key.slice(searchPrefix.length).split('.')[0])) localStorage.removeItem(key);
  }
  const remaining = deletionJournal(owner).filter((id) => !removed.has(id));
  if (remaining.length) localStorage.setItem(journalKey(owner), JSON.stringify(remaining));
  else localStorage.removeItem(journalKey(owner));
}
