// Minimal markdown parser for release notes.
//
// Release bodies come from GitHub as markdown. Rendering them as plain text
// left literal "##" and "###" in the panel, which reads as broken rather than
// as a heading.
//
// This parses into a node tree that the template renders with v-for and v-if,
// so nothing is ever passed to v-html. That matters: the notes are remote
// content, and v-html would make every release body an injection vector. A
// node tree cannot inject markup because the template decides the elements.
//
// Only the subset GitHub release notes actually use is supported — headings,
// paragraphs, ordered/unordered lists, fenced code, blockquotes, rules, and
// inline bold/italic/code/links. Anything unrecognised falls through as text.

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }

export type BlockNode =
  | { type: 'heading'; level: number; inline: InlineNode[] }
  | { type: 'paragraph'; inline: InlineNode[] }
  | { type: 'list'; ordered: boolean; items: InlineNode[][] }
  | { type: 'code'; text: string }
  | { type: 'quote'; inline: InlineNode[] }
  | { type: 'rule' }

const SAFE_PROTOCOL = /^https?:\/\//i

// Order matters: code first so ** inside a code span is not treated as bold,
// and links before emphasis so [**x**](url) keeps its brackets.
const INLINE_PATTERN =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*]+\*)|(_[^_]+_)/

function parseInline(source: string): InlineNode[] {
  const nodes: InlineNode[] = []
  let rest = source

  while (rest.length > 0) {
    const match = INLINE_PATTERN.exec(rest)
    if (!match || match.index === undefined) {
      nodes.push({ type: 'text', text: rest })
      break
    }
    if (match.index > 0) {
      nodes.push({ type: 'text', text: rest.slice(0, match.index) })
    }
    const token = match[0]
    rest = rest.slice(match.index + token.length)

    if (token.startsWith('`')) {
      nodes.push({ type: 'code', text: token.slice(1, -1) })
    } else if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push({ type: 'strong', text: token.slice(2, -2) })
    } else if (token.startsWith('[')) {
      const split = token.indexOf('](')
      const text = token.slice(1, split)
      const href = token.slice(split + 2, -1)
      // A javascript: or data: href would be a live link in the renderer.
      // Anything that is not plainly http(s) degrades to its label.
      if (SAFE_PROTOCOL.test(href)) {
        nodes.push({ type: 'link', text, href })
      } else {
        nodes.push({ type: 'text', text })
      }
    } else {
      nodes.push({ type: 'em', text: token.slice(1, -1) })
    }
  }

  return nodes
}

const HEADING = /^(#{1,6})\s+(.*)$/
const UNORDERED = /^\s*[-*+]\s+(.*)$/
const ORDERED = /^\s*\d+[.)]\s+(.*)$/
const RULE = /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/
const FENCE = /^\s*```/

export function parseMarkdown(source: string): BlockNode[] {
  const blocks: BlockNode[] = []
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''

    if (line.trim() === '') {
      index += 1
      continue
    }

    if (FENCE.test(line)) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !FENCE.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      blocks.push({ type: 'code', text: body.join('\n') })
      continue
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: (heading[1] ?? '#').length,
        inline: parseInline((heading[2] ?? '').trim())
      })
      index += 1
      continue
    }

    if (UNORDERED.test(line) || ORDERED.test(line)) {
      const ordered = ORDERED.test(line)
      const items: InlineNode[][] = []
      while (index < lines.length) {
        const current = lines[index] ?? ''
        const match = ordered ? ORDERED.exec(current) : UNORDERED.exec(current)
        if (!match) break
        items.push(parseInline((match[1] ?? '').trim()))
        index += 1
      }
      blocks.push({ type: 'list', ordered, items })
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const body: string[] = []
      while (index < lines.length && /^\s*>\s?/.test(lines[index] ?? '')) {
        body.push((lines[index] ?? '').replace(/^\s*>\s?/, ''))
        index += 1
      }
      blocks.push({ type: 'quote', inline: parseInline(body.join(' ').trim()) })
      continue
    }

    // Paragraph: consume until a blank line or the start of another block.
    const body: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (
        current.trim() === '' ||
        HEADING.test(current) ||
        UNORDERED.test(current) ||
        ORDERED.test(current) ||
        FENCE.test(current) ||
        RULE.test(current) ||
        /^\s*>\s?/.test(current)
      ) {
        break
      }
      body.push(current.trim())
      index += 1
    }
    blocks.push({ type: 'paragraph', inline: parseInline(body.join(' ')) })
  }

  return blocks
}
