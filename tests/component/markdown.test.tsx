import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import DOMPurify from 'dompurify';
import { Markdown } from '@/ui/Markdown';

describe('Markdown', () => {
  describe('blocks tracking requests and UI spoofing vectors', () => {
    it('strips background attributes from table and td elements while preserving table structure', () => {
      const payload = [
        '<table background="https://tracker.example/table.gif">',
        '<thead><tr><th>Col</th></tr></thead>',
        '<tbody><tr><td background="https://tracker.example/cell.gif">Cell</td></tr></tbody>',
        '</table>',
      ].join('');

      const { container } = render(<Markdown text={payload} />);
      const table = container.querySelector('table');
      const td = container.querySelector('td');

      expect(table).not.toBeNull();
      expect(td).not.toBeNull();
      expect(table).not.toHaveAttribute('background');
      expect(td).not.toHaveAttribute('background');
      expect(td).toHaveTextContent('Cell');
    });

    it('strips dialog, form controls, canvas, map/area, and media tags', () => {
      const payload = [
        '<dialog open>Fake modal</dialog>',
        '<form><fieldset><textarea>secret</textarea><select><option>opt</option></select><input value="x" /><button>Submit</button></fieldset></form>',
        '<canvas width="100" height="100">Canvas fallback</canvas>',
        '<map name="spoof"><area shape="rect" coords="0,0,10,10" href="https://evil.example" /></map>',
        '<img src="https://tracker.example/pixel.png" alt="px" />',
        '<script>window.__xss = true;</script>',
        '<style>.ax-markdown { display: none; }</style>',
      ].join('\n');

      const { container } = render(<Markdown text={payload} />);

      for (const forbidden of [
        'dialog',
        'form',
        'fieldset',
        'textarea',
        'select',
        'option',
        'input',
        'button',
        'canvas',
        'map',
        'area',
        'img',
        'script',
        'style',
      ]) {
        expect(container.querySelector(forbidden)).toBeNull();
      }
    });

    it('strips nested form payloads and prevents template-bypass reassembly', () => {
      const payload = [
        '<form><form><input name="x" /><button>Steal</button></form></form>',
        '',
        'Before',
        '',
        '<form><form><math><mtext></form><form><mglyph><style></math><img src=x onerror=alert(1)></form></form>',
      ].join('\n');

      const { container } = render(<Markdown text={payload} />);

      for (const forbidden of ['form', 'input', 'button', 'math', 'style', 'img']) {
        expect(container.querySelector(forbidden)).toBeNull();
      }
      expect(container.innerHTML).not.toContain('onerror');
      expect(container.textContent).toContain('Before');

      const templateSanitized = DOMPurify.sanitize('<form>{<form></form>{7*7}}</form>', {
        SAFE_FOR_TEMPLATES: true,
      });
      expect(templateSanitized).not.toContain('{{');
    });

    it('strips popover, download, class, id, style, data-*, and aria-* attributes', () => {
      const payload = [
        '<p class="ax-error" id="fake-error" style="color:red" popover="auto" data-testid="spoof" aria-label="Spoofed">Alert text</p>',
        '<a href="https://example.com/file" download="malware.exe" class="ax-btn" id="fake-btn" style="padding:8px" data-action="phish" aria-pressed="true">Download</a>',
      ].join('\n');

      const { container } = render(<Markdown text={payload} />);
      const p = container.querySelector('p');
      const a = container.querySelector('a');

      expect(p).not.toBeNull();
      expect(p).toHaveTextContent('Alert text');
      expect(p).not.toHaveAttribute('class');
      expect(p).not.toHaveAttribute('id');
      expect(p).not.toHaveAttribute('style');
      expect(p).not.toHaveAttribute('popover');
      expect(p).not.toHaveAttribute('data-testid');
      expect(p).not.toHaveAttribute('aria-label');

      expect(a).not.toBeNull();
      expect(a).toHaveAttribute('href', 'https://example.com/file');
      expect(a).toHaveAttribute('target', '_blank');
      expect(a).toHaveAttribute('rel', 'noopener noreferrer');
      expect(a).not.toHaveAttribute('download');
      expect(a).not.toHaveAttribute('class');
      expect(a).not.toHaveAttribute('id');
      expect(a).not.toHaveAttribute('style');
      expect(a).not.toHaveAttribute('data-action');
      expect(a).not.toHaveAttribute('aria-pressed');
    });

    it('strips href, target, and rel injected onto non-anchor allowed tags', () => {
      const payload = '<p href="https://example.com" target="_self" rel="opener">Paragraph</p>';
      const { container } = render(<Markdown text={payload} />);
      const p = container.querySelector('p');

      expect(p).not.toBeNull();
      expect(p).not.toHaveAttribute('href');
      expect(p).not.toHaveAttribute('target');
      expect(p).not.toHaveAttribute('rel');
    });
  });

  describe('enforces strict http/https link handling', () => {
    it.each([
      ['ftp:', '<a href="ftp://files.example/pub">FTP link</a>'],
      ['tel:', '<a href="tel:+15551234567">Call me</a>'],
      ['mailto:', '<a href="mailto:user@example.com">Email me</a>'],
      ['javascript:', '<a href="javascript:alert(1)">JS link</a>'],
      ['data:', '<a href="data:text/html,<script>alert(1)</script>">Data link</a>'],
      ['protocol-relative //', '<a href="//evil.example/track">Proto relative</a>'],
      ['relative /', '<a href="/internal/settings">Root relative</a>'],
      ['relative path', '<a href="relative/path">Relative</a>'],
      ['fragment #', '<a href="#section">Fragment</a>'],
      ['malformed https://', '<a href="https://" target="_self" rel="opener">Malformed</a>'],
      ['scheme without slashes', '<a href="https:example.com">No slashes</a>'],
    ])('strips href on %s links', (_label, payload) => {
      const { container } = render(<Markdown text={payload} />);
      const anchor = container.querySelector('a');

      expect(anchor).not.toBeNull();
      expect(anchor).not.toHaveAttribute('href');
      expect(anchor).not.toHaveAttribute('target');
      expect(anchor).not.toHaveAttribute('rel');
    });

    it('preserves http: and https: links with target="_blank" and rel="noopener noreferrer"', () => {
      const payload = [
        '[HTTP Site](http://example.com/docs)',
        '',
        '<a href="https://example.com/guide?tab=1#top" target="_self" rel="opener">HTTPS Guide</a>',
      ].join('\n');

      const { container } = render(<Markdown text={payload} />);
      const links = container.querySelectorAll('a');

      expect(links).toHaveLength(2);
      expect(links[0]).toHaveAttribute('href', 'http://example.com/docs');
      expect(links[0]).toHaveAttribute('target', '_blank');
      expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');

      expect(links[1]).toHaveAttribute('href', 'https://example.com/guide?tab=1#top');
      expect(links[1]).toHaveAttribute('target', '_blank');
      expect(links[1]).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('does not pollute the global DOMPurify singleton with hooks', () => {
      render(<Markdown text="[Safe](https://example.com)" />);

      const globalResult = DOMPurify.sanitize('<a href="https://example.com">Global</a>');
      expect(globalResult).not.toContain('target="_blank"');
      expect(globalResult).not.toContain('noopener noreferrer');
    });
  });

  describe('renders legitimate GFM prose intact', () => {
    it('renders headings, paragraphs, emphasis, code, blockquotes, lists, tables, hr, br, and links inside .ax-markdown', () => {
      const gfm = [
        '# Heading 1',
        '## Heading 2',
        '### Heading 3',
        '',
        'Paragraph with **bold**, *italic*, ~~strike~~, and `inline code`.',
        '',
        'Line one<br>Line two',
        '',
        '---',
        '',
        '> Quoted guidance',
        '',
        '- Bullet A',
        '- Bullet B',
        '',
        '1. First',
        '2. Second',
        '',
        '```ts',
        'const x = 42;',
        '```',
        '',
        '| Name | Value |',
        '| --- | --- |',
        '| Alpha | 1 |',
        '',
        'Visit [Anexo](https://example.com/anexo).',
      ].join('\n');

      const { container } = render(<Markdown text={gfm} />);
      const wrapper = container.querySelector('.ax-markdown');

      expect(wrapper).not.toBeNull();
      expect(wrapper?.querySelector('h1')).toHaveTextContent('Heading 1');
      expect(wrapper?.querySelector('h2')).toHaveTextContent('Heading 2');
      expect(wrapper?.querySelector('h3')).toHaveTextContent('Heading 3');
      expect(wrapper?.querySelector('strong')).toHaveTextContent('bold');
      expect(wrapper?.querySelector('em')).toHaveTextContent('italic');
      expect(wrapper?.querySelector('del')).toHaveTextContent('strike');
      expect(wrapper?.querySelector('p code')).toHaveTextContent('inline code');
      expect(wrapper?.querySelector('br')).not.toBeNull();
      expect(wrapper?.querySelector('hr')).not.toBeNull();
      expect(wrapper?.querySelector('blockquote')).toHaveTextContent('Quoted guidance');
      expect(wrapper?.querySelectorAll('ul > li')).toHaveLength(2);
      expect(wrapper?.querySelectorAll('ol > li')).toHaveLength(2);
      expect(wrapper?.querySelector('pre > code')).toHaveTextContent('const x = 42;');
      expect(wrapper?.querySelector('table thead th')).toHaveTextContent('Name');
      expect(wrapper?.querySelector('table tbody td')).toHaveTextContent('Alpha');

      const link = wrapper?.querySelector('a');
      expect(link).toHaveAttribute('href', 'https://example.com/anexo');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
  });
});
