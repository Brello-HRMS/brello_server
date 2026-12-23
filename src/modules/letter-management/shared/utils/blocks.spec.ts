import { blocksFromLegacy, resolveBlocks, splitBlocks } from './blocks';

describe('letter blocks', () => {
  it('converts legacy arrays to paragraphs-then-bullets', () => {
    expect(blocksFromLegacy(['P1', 'P2'], ['B1'])).toEqual([
      { type: 'paragraph', text: 'P1' },
      { type: 'paragraph', text: 'P2' },
      { type: 'bullet', text: 'B1' },
    ]);
  });

  it('splits blocks back into the legacy arrays', () => {
    expect(
      splitBlocks([
        { type: 'bullet', text: 'B1' },
        { type: 'paragraph', text: 'P1' },
      ]),
    ).toEqual({ paragraphs: ['P1'], bullet_list: ['B1'] });
  });

  it('prefers stored blocks and falls back to the legacy arrays', () => {
    const blocks = [{ type: 'bullet' as const, text: 'B' }];
    expect(resolveBlocks({ blocks, paragraphs: ['x'] })).toBe(blocks);
    expect(
      resolveBlocks({ blocks: null, paragraphs: ['P'], bullet_list: [] }),
    ).toEqual([{ type: 'paragraph', text: 'P' }]);
  });
});
