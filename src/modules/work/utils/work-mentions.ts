/**
 * Comment mentions are stored inline in the Markdown body as
 * `@[Display Name](user:<uuid>)`. The display name is a snapshot for readers;
 * the id is what notifications use.
 */
const MENTION_PATTERN =
  /@\[([^\]\n]{1,120})\]\(user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

/** Unique user ids mentioned in a comment body, in order of first appearance */
export function extractMentionedUserIds(body: string | null | undefined) {
  if (!body) return [];
  const ids = new Set<string>();
  for (const match of body.matchAll(MENTION_PATTERN)) {
    ids.add(match[2].toLowerCase());
  }
  return [...ids];
}

/** Replaces mention tokens with `@Name`, for plain-text previews */
export function mentionsToPlainText(body: string) {
  return body.replace(MENTION_PATTERN, (_m, name: string) => `@${name}`);
}
