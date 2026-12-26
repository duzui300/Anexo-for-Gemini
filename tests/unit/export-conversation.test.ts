import { describe, expect, it } from 'vitest';
import type { Bookmark, Note } from '@/data/schema';
import {
  conversationFileName,
  conversationToHtml,
  conversationToMarkdown,
} from '@/domain/export-conversation';
import type { ConversationDetail } from '@/types/conversation';

const detail: ConversationDetail = {
  id: 'conv-1234abcd',
  title: 'Local-first <notes>',
  createTime: Date.UTC(2026, 9, 1, 12, 0, 0),
  updateTime: Date.UTC(2026, 9, 2, 12, 0, 0),
  messages: [
    { id: 'm1', role: 'user', text: 'How should bookmarks work?', createTime: null },
    {
      id: 'm2',
      role: 'assistant',
      text: 'Anchor to stable IDs.\n\nUse the API mapping.',
      createTime: null,
    },
    { id: 'm3', role: 'system', text: 'ignored', createTime: null },
  ],
};

const sampleNotes: Note[] = [
  {
    id: 'n1',
    conversationId: 'conv-1234abcd',
    messageId: 'm2',
    messageIndex: 1,
    role: 'assistant',
    anchorText: 'Anchor to <stable> IDs',
    text: 'Check <img src=x onerror=alert(1)> & verify "quotes"',
    conversationTitle: 'Local-first <notes>',
    createdAt: 200,
    updatedAt: 200,
    orphaned: false,
  },
  {
    id: 'n-other',
    conversationId: 'conv-other',
    messageId: 'm9',
    messageIndex: 0,
    role: 'user',
    anchorText: null,
    text: 'Should not leak into conv-1234abcd',
    conversationTitle: 'Other',
    createdAt: 100,
    updatedAt: 100,
    orphaned: false,
  },
];

const sampleBookmarks: Bookmark[] = [
  {
    id: 'b1',
    conversationId: 'conv-1234abcd',
    messageId: 'm1',
    messageIndex: 0,
    role: 'user',
    preview: 'How should <bookmarks> & "notes" work?',
    conversationTitle: 'Local-first <notes>',
    createdAt: 150,
  },
  {
    id: 'b-other',
    conversationId: 'conv-other',
    messageId: 'm9',
    messageIndex: 0,
    role: 'user',
    preview: 'Other conversation bookmark',
    conversationTitle: 'Other',
    createdAt: 100,
  },
];

describe('conversation export', () => {
  it('writes a readable Markdown transcript and omits empty appendix when no annotations exist', () => {
    const markdown = conversationToMarkdown(detail);
    expect(markdown).toContain('# Local-first <notes>');
    expect(markdown).toContain('### 🧑 User');
    expect(markdown).toContain('How should bookmarks work?');
    expect(markdown).toContain('### 🤖 Assistant');
    expect(markdown).toContain('Anchor to stable IDs.');
    expect(markdown).not.toContain('ignored');
    expect(markdown).not.toContain('## Notes & Bookmarks');
    expect(markdown).not.toContain('### Notes');
    expect(markdown).not.toContain('### Bookmarks');
  });

  it('includes Notes and Bookmarks appendix in Markdown and filters out other conversations', () => {
    const markdown = conversationToMarkdown(detail, {
      notes: sampleNotes,
      bookmarks: sampleBookmarks,
    });
    expect(markdown).toContain('## Notes & Bookmarks');
    expect(markdown).toContain('### Notes');
    expect(markdown).toContain('**Message #2 (Assistant)**');
    expect(markdown).toContain('  > Anchor to <stable> IDs');
    expect(markdown).toContain('Check <img src=x onerror=alert(1)> & verify "quotes"');
    expect(markdown).toContain('### Bookmarks');
    expect(markdown).toContain('**Message #1 (User)**: How should <bookmarks> & "notes" work?');
    expect(markdown).not.toContain('Should not leak into conv-1234abcd');
    expect(markdown).not.toContain('Other conversation bookmark');
  });

  it('omits empty subsection when only notes or only bookmarks exist', () => {
    const notesOnlyMd = conversationToMarkdown(detail, { notes: sampleNotes, bookmarks: [] });
    expect(notesOnlyMd).toContain('### Notes');
    expect(notesOnlyMd).not.toContain('### Bookmarks');

    const bookmarksOnlyHtml = conversationToHtml(detail, { notes: [], bookmarks: sampleBookmarks });
    expect(bookmarksOnlyHtml).toContain('class="appendix-section appendix-bookmarks"');
    expect(bookmarksOnlyHtml).not.toContain('class="appendix-section appendix-notes"');

    const disabledMd = conversationToMarkdown(detail, {
      notes: sampleNotes,
      bookmarks: sampleBookmarks,
      includeAnnotations: false,
    });
    expect(disabledMd).not.toContain('## Notes & Bookmarks');
  });

  it('escapes untrusted text in messages, notes, anchors, and bookmarks in HTML export', () => {
    const html = conversationToHtml(
      {
        ...detail,
        messages: [
          { id: 'm1', role: 'user', text: '<script>alert("x")</script>', createTime: null },
        ],
      },
      {
        notes: sampleNotes,
        bookmarks: sampleBookmarks,
      },
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Local-first &lt;notes&gt;');
    expect(html).toContain('Anchor to &lt;stable&gt; IDs');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; verify &quot;quotes&quot;');
    expect(html).toContain('How should &lt;bookmarks&gt; &amp; &quot;notes&quot; work?');
    expect(html).not.toContain('Should not leak into conv-1234abcd');
  });

  it('includes @page and @media print CSS rules in HTML export', () => {
    const html = conversationToHtml(detail);
    expect(html).toContain('@page { margin: 16mm 14mm; }');
    expect(html).toContain('@media print {');
    expect(html).toContain('print-color-adjust: exact');
    expect(html).toContain('break-inside: avoid');
    expect(html).not.toContain('class="appendix"');
  });

  it('includes a restrictive Content-Security-Policy meta tag before <title> in HTML export', () => {
    const html = conversationToHtml(detail);
    const cspMeta =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\';">';
    const charsetIndex = html.indexOf('<meta charset="utf-8">');
    const cspIndex = html.indexOf(cspMeta);
    const titleIndex = html.indexOf('<title>');
    expect(charsetIndex).toBeGreaterThan(-1);
    expect(cspIndex).toBeGreaterThan(charsetIndex);
    expect(titleIndex).toBeGreaterThan(cspIndex);
  });

  it('renders single newlines as <br> without escaping the tag', () => {
    const html = conversationToHtml({
      ...detail,
      messages: [{ id: 'm1', role: 'user', text: 'line 1\nline 2 & <b>raw</b>', createTime: null }],
    });
    expect(html).toContain('<p>line 1<br>line 2 &amp; &lt;b&gt;raw&lt;/b&gt;</p>');
    expect(html).not.toContain('&lt;br&gt;');
  });

  it('builds a filesystem-safe file name', () => {
    expect(conversationFileName(detail, 'md')).toBe('gemini-local-first-notes-conv-123.md');
    expect(conversationFileName({ ...detail, id: '../evil/id' }, 'md')).toBe(
      'gemini-local-first-notes-evilid.md',
    );
  });
});
