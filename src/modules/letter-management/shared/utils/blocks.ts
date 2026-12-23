import type {
  LetterBlock,
  LetterBlockType,
} from '../interfaces/render-model.interface';

export const LETTER_BLOCK_TYPES: LetterBlockType[] = ['paragraph', 'bullet'];

/** Legacy shape → ordered blocks (paragraphs first, then bullets — exactly how letters rendered before blocks existed). */
export function blocksFromLegacy(
  paragraphs: string[] | null | undefined,
  bullets: string[] | null | undefined,
): LetterBlock[] {
  return [
    ...(paragraphs ?? []).map((text) => ({ type: 'paragraph' as const, text })),
    ...(bullets ?? []).map((text) => ({ type: 'bullet' as const, text })),
  ];
}

/** Ordered blocks → legacy shape, kept in sync so old readers still work. */
export function splitBlocks(blocks: LetterBlock[]): {
  paragraphs: string[];
  bullet_list: string[];
} {
  return {
    paragraphs: blocks.filter((b) => b.type === 'paragraph').map((b) => b.text),
    bullet_list: blocks.filter((b) => b.type === 'bullet').map((b) => b.text),
  };
}

/** The blocks to render for a stored template, falling back to the legacy fields for rows without blocks. */
export function resolveBlocks(content: {
  blocks?: LetterBlock[] | null;
  paragraphs?: string[] | null;
  bullet_list?: string[] | null;
}): LetterBlock[] {
  if (Array.isArray(content.blocks) && content.blocks.length > 0) {
    return content.blocks;
  }
  return blocksFromLegacy(content.paragraphs, content.bullet_list);
}
