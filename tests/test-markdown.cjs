// ============================================================================
// Release-notes markdown parser test suite
// ============================================================================
//
// The What's new panel renders GitHub release bodies. They arrive as markdown,
// and the panel used to print them verbatim, so a body starting with "## Send
// feedback" showed the hashes instead of a heading.
//
// The parser emits a node tree rather than HTML — the template decides every
// element, so a release body cannot inject markup. These tests pin the parts
// that matter: headings lose their hashes, lists become lists, and a link with
// a non-http scheme degrades to plain text instead of becoming a live href.
//
// Run from the repository root:
//
//   npm run test:markdown
// ============================================================================
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '..');
const modulePath = path.join(repoRoot, 'renderer', 'src', 'lib', 'markdown.ts');

// The parser is TypeScript with no runtime imports. Transpile it with the
// TypeScript compiler the renderer already depends on rather than hand-rolling
// a type stripper — a regex stripper breaks on union types.
function loadParser() {
  const ts = require('typescript');
  const source = fs.readFileSync(modulePath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  });
  const module = { exports: {} };
  new Function('exports', 'module', outputText)(module.exports, module);
  return module.exports;
}

const { parseMarkdown } = loadParser();

describe('release notes markdown', () => {
  test('a heading loses its hashes and keeps its level', () => {
    const blocks = parseMarkdown('## Send feedback without leaving the page');
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[0].level, 2);
    assert.deepEqual(blocks[0].inline, [
      { type: 'text', text: 'Send feedback without leaving the page' }
    ]);
  });

  test('a paragraph is separated from the heading above it', () => {
    const blocks = parseMarkdown('## Title\n\nBody text here.');
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[1].type, 'paragraph');
    assert.deepEqual(blocks[1].inline, [{ type: 'text', text: 'Body text here.' }]);
  });

  test('unordered list items become a list, not literal dashes', () => {
    const blocks = parseMarkdown('- one\n- two\n- three');
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'list');
    assert.equal(blocks[0].ordered, false);
    assert.equal(blocks[0].items.length, 3);
    assert.deepEqual(blocks[0].items[0], [{ type: 'text', text: 'one' }]);
  });

  test('ordered list items keep their order', () => {
    const blocks = parseMarkdown('1. first\n2. second');
    assert.equal(blocks[0].type, 'list');
    assert.equal(blocks[0].ordered, true);
    assert.equal(blocks[0].items.length, 2);
  });

  test('bold and inline code are recognised', () => {
    const blocks = parseMarkdown('A **bold** word and `code`.');
    const inline = blocks[0].inline;
    assert.ok(inline.some((n) => n.type === 'strong' && n.text === 'bold'));
    assert.ok(inline.some((n) => n.type === 'code' && n.text === 'code'));
  });

  test('an http link becomes a link node', () => {
    const blocks = parseMarkdown('See [the docs](https://example.com/x).');
    const link = blocks[0].inline.find((n) => n.type === 'link');
    assert.ok(link);
    assert.equal(link.href, 'https://example.com/x');
    assert.equal(link.text, 'the docs');
  });

  test('a javascript: link degrades to text instead of a live href', () => {
    const blocks = parseMarkdown('[click](javascript:alert(1))');
    const link = blocks[0].inline.find((n) => n.type === 'link');
    assert.equal(link, undefined);
    assert.ok(blocks[0].inline.some((n) => n.type === 'text' && n.text === 'click'));
  });

  test('a fenced code block keeps its body verbatim', () => {
    const blocks = parseMarkdown('```\nconst a = 1\n```');
    assert.equal(blocks[0].type, 'code');
    assert.equal(blocks[0].text, 'const a = 1');
  });

  test('a horizontal rule is its own block', () => {
    const blocks = parseMarkdown('above\n\n---\n\nbelow');
    assert.ok(blocks.some((b) => b.type === 'rule'));
  });

  test('the real beta.13 body renders as headings and paragraphs', () => {
    const body = [
      '## Send feedback without leaving the page',
      '',
      'A feedback bubble now sits beside the snow toggle in the sidebar.',
      '',
      '### Removed',
      '',
      'The old ARC Feedback page is gone. The bubble replaces it.'
    ].join('\n');
    const blocks = parseMarkdown(body);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['heading', 'paragraph', 'heading', 'paragraph']
    );
    assert.equal(blocks[0].level, 2);
    assert.equal(blocks[2].level, 3);
    // No block may still carry the literal hashes.
    for (const block of blocks) {
      if (block.type === 'heading') {
        const text = block.inline.map((n) => n.text).join('');
        assert.ok(!text.includes('#'), `heading still contains hashes: ${text}`);
      }
    }
  });
});
