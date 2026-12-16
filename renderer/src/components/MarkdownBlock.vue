<script setup lang="ts">
import { computed } from 'vue'
import { parseMarkdown, type BlockNode, type InlineNode } from '../lib/markdown'

const props = defineProps<{ source: string }>()

const blocks = computed<BlockNode[]>(() => parseMarkdown(props.source))

// Headings inside a release body are section labels, not document structure.
// Clamping to h4/h5 keeps them below the page's own h3 without losing the
// visual hierarchy the notes author intended.
function headingTag(level: number): string {
  return `h${Math.min(Math.max(level + 2, 4), 6)}`
}

function inlineKey(node: InlineNode, index: number): string {
  return `${node.type}-${index}`
}
</script>

<template>
  <div class="md">
    <template v-for="(block, blockIndex) in blocks" :key="blockIndex">
      <component
        :is="headingTag(block.level)"
        v-if="block.type === 'heading'"
        class="md-heading"
      >
        <template v-for="(node, i) in block.inline" :key="inlineKey(node, i)">
          <strong v-if="node.type === 'strong'">{{ node.text }}</strong>
          <em v-else-if="node.type === 'em'">{{ node.text }}</em>
          <code v-else-if="node.type === 'code'" class="md-code">{{ node.text }}</code>
          <a v-else-if="node.type === 'link'" :href="node.href" class="md-link">{{ node.text }}</a>
          <template v-else>{{ node.text }}</template>
        </template>
      </component>

      <p v-else-if="block.type === 'paragraph'" class="md-paragraph">
        <template v-for="(node, i) in block.inline" :key="inlineKey(node, i)">
          <strong v-if="node.type === 'strong'">{{ node.text }}</strong>
          <em v-else-if="node.type === 'em'">{{ node.text }}</em>
          <code v-else-if="node.type === 'code'" class="md-code">{{ node.text }}</code>
          <a v-else-if="node.type === 'link'" :href="node.href" class="md-link">{{ node.text }}</a>
          <template v-else>{{ node.text }}</template>
        </template>
      </p>

      <component
        :is="block.ordered ? 'ol' : 'ul'"
        v-else-if="block.type === 'list'"
        class="md-list"
      >
        <li v-for="(item, itemIndex) in block.items" :key="itemIndex">
          <template v-for="(node, i) in item" :key="inlineKey(node, i)">
            <strong v-if="node.type === 'strong'">{{ node.text }}</strong>
            <em v-else-if="node.type === 'em'">{{ node.text }}</em>
            <code v-else-if="node.type === 'code'" class="md-code">{{ node.text }}</code>
            <a v-else-if="node.type === 'link'" :href="node.href" class="md-link">{{ node.text }}</a>
            <template v-else>{{ node.text }}</template>
          </template>
        </li>
      </component>

      <pre v-else-if="block.type === 'code'" class="md-pre"><code>{{ block.text }}</code></pre>

      <blockquote v-else-if="block.type === 'quote'" class="md-quote">
        <template v-for="(node, i) in block.inline" :key="inlineKey(node, i)">
          <strong v-if="node.type === 'strong'">{{ node.text }}</strong>
          <em v-else-if="node.type === 'em'">{{ node.text }}</em>
          <code v-else-if="node.type === 'code'" class="md-code">{{ node.text }}</code>
          <a v-else-if="node.type === 'link'" :href="node.href" class="md-link">{{ node.text }}</a>
          <template v-else>{{ node.text }}</template>
        </template>
      </blockquote>

      <hr v-else-if="block.type === 'rule'" class="md-rule" />
    </template>
  </div>
</template>
