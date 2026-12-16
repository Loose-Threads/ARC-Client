<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useServerConnection } from '../composables/useServerConnection'

type FeedbackCategory = 'bug' | 'feature' | 'improvement' | 'other' | null

const CATEGORY_OPTIONS: Array<{ value: FeedbackCategory; label: string }> = [
  { value: null, label: 'None' },
  { value: 'bug', label: 'Bug' },
  { value: 'feature', label: 'Feature' },
  { value: 'improvement', label: 'Improvement' },
  { value: 'other', label: 'Other' }
]

const { isAuthenticated, isConnected, currentUser } = useServerConnection()
const route = useRoute()

const open = ref(false)
const name = ref('')
const issue = ref('')
const category = ref<FeedbackCategory>(null)
const useMyName = ref(false)
const submitting = ref(false)
const status = ref('')
const statusTone = ref<'idle' | 'success' | 'error'>('idle')
const root = ref<HTMLElement | null>(null)
const button = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const panelStyle = ref<Record<string, string>>({})

const signedInName = computed(() => currentUser.value?.username ?? '')
const canSubmit = computed(() => issue.value.trim().length > 0 && !submitting.value)
const effectiveName = computed(() => {
  if (isAuthenticated.value && useMyName.value) return signedInName.value
  return name.value.trim()
})

watch(useMyName, (value) => {
  if (value) name.value = ''
})

function positionPanel() {
  const rect = button.value?.getBoundingClientRect()
  if (!rect) return
  const width = Math.min(300, window.innerWidth - 32)
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
  const panelHeight = panel.value?.offsetHeight ?? 0
  const spaceBelow = window.innerHeight - rect.bottom - 8
  const openAbove = panelHeight > 0 && spaceBelow < panelHeight && rect.top - 8 > spaceBelow
  let top = openAbove ? Math.max(8, rect.top - 8 - panelHeight) : rect.bottom + 8
  if (panelHeight > 0 && top + panelHeight > window.innerHeight - 8) {
    top = Math.max(8, window.innerHeight - panelHeight - 8)
  }
  panelStyle.value = {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${width}px`
  }
}

async function toggle() {
  open.value = !open.value
  if (open.value) {
    status.value = ''
    statusTone.value = 'idle'
    positionPanel()
    await nextTick()
    positionPanel()
  }
}

function close() {
  open.value = false
}

function selectCategory(value: FeedbackCategory) {
  category.value = value
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) close()
}

function onDocumentClick(event: MouseEvent) {
  if (!open.value) return
  if (root.value && !root.value.contains(event.target as Node)) close()
}

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  status.value = ''
  statusTone.value = 'idle'
  try {
    const result = await window.electronAPI.sendFeedback({
      name: effectiveName.value || null,
      issue: issue.value.trim(),
      category: category.value,
      page: typeof route.name === 'string' ? route.name : null
    })
    if (result?.success === false) {
      throw new Error(result.error || 'Could not send feedback')
    }
    issue.value = ''
    category.value = null
    name.value = ''
    useMyName.value = false
    status.value = 'Thanks — feedback sent.'
    statusTone.value = 'success'
    setTimeout(() => {
      if (statusTone.value === 'success') close()
    }, 1400)
  } catch (error: any) {
    status.value = error?.message || 'Could not send feedback. Try again.'
    statusTone.value = 'error'
  } finally {
    submitting.value = false
  }
}

function onResize() {
  if (open.value) positionPanel()
}

function onScroll() {
  if (open.value) positionPanel()
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('mousedown', onDocumentClick)
  window.addEventListener('resize', onResize)
  window.addEventListener('scroll', onScroll, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('mousedown', onDocumentClick)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('scroll', onScroll, true)
})
</script>

<template>
  <div ref="root" class="feedback-bubble">
    <transition name="feedback-pop">
      <div v-if="open" ref="panel" class="feedback-bubble__panel" :style="panelStyle" role="dialog" aria-label="Send feedback">
        <div class="feedback-bubble__head">
          <span class="feedback-bubble__title">Send feedback</span>
          <button type="button" class="feedback-bubble__close" aria-label="Close feedback" @click="close">×</button>
        </div>

        <label v-if="isAuthenticated" class="feedback-bubble__check">
          <input v-model="useMyName" type="checkbox" />
          <span>Use my name ({{ signedInName }})</span>
        </label>

        <input
          v-if="!isAuthenticated || !useMyName"
          v-model="name"
          class="feedback-bubble__input"
          type="text"
          maxlength="100"
          placeholder="Name (optional)"
          autocomplete="off"
        />

        <textarea
          v-model="issue"
          class="feedback-bubble__textarea"
          rows="3"
          maxlength="2000"
          placeholder="What's on your mind?"
        ></textarea>

        <div class="feedback-bubble__categories" role="group" aria-label="Category">
          <button
            v-for="option in CATEGORY_OPTIONS"
            :key="option.label"
            type="button"
            class="feedback-bubble__chip"
            :class="{ 'feedback-bubble__chip--active': category === option.value }"
            :aria-pressed="category === option.value"
            @click="selectCategory(option.value)"
          >{{ option.label }}</button>
        </div>

        <div class="feedback-bubble__foot">
          <span
            v-if="status"
            class="feedback-bubble__status"
            :class="`feedback-bubble__status--${statusTone}`"
          >{{ status }}</span>
          <span v-else-if="!isConnected" class="feedback-bubble__status">Connect to send</span>
          <button
            type="button"
            class="feedback-bubble__send"
            :disabled="!canSubmit || !isConnected"
            @click="submit"
          >
            {{ submitting ? 'Sending…' : 'Send' }}
          </button>
        </div>
      </div>
    </transition>

    <button
      ref="button"
      type="button"
      class="feedback-bubble__button"
      :aria-label="open ? 'Close feedback' : 'Send feedback'"
      :aria-expanded="open"
      :title="open ? 'Close feedback' : 'Send feedback'"
      @click="toggle"
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.feedback-bubble {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.feedback-bubble__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: rgba(35, 35, 35, 0.9);
  color: #fff;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
  transition: background 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease;
}

.feedback-bubble__button:hover {
  background: rgba(55, 55, 55, 0.95);
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
}

.feedback-bubble__button:active {
  transform: translateY(0);
}

.feedback-bubble__panel {
  padding: 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  color: var(--text-primary);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 10000;
}

.feedback-bubble__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.feedback-bubble__title {
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.feedback-bubble__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.feedback-bubble__close:hover {
  background: var(--surface-3);
  color: var(--text-primary);
}

.feedback-bubble__check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.75rem;
  color: var(--text-secondary);
  cursor: pointer;
}

.feedback-bubble__check input {
  accent-color: var(--accent);
}

.feedback-bubble__input,
.feedback-bubble__textarea {
  width: 100%;
  padding: 8px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 0.8rem;
  resize: vertical;
}

.feedback-bubble__input:focus,
.feedback-bubble__textarea:focus {
  outline: none;
  border-color: var(--accent);
}

.feedback-bubble__categories {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.feedback-bubble__chip {
  padding: 2px 8px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-pill);
  background: var(--surface-1);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 0.7rem;
  cursor: pointer;
}

.feedback-bubble__chip:hover {
  border-color: var(--accent);
  color: var(--text-primary);
}

.feedback-bubble__chip--active {
  border-color: transparent;
  background: var(--accent-soft);
  color: var(--accent);
}

.feedback-bubble__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.feedback-bubble__status {
  font-size: 0.7rem;
  color: var(--text-tertiary);
}

.feedback-bubble__status--success {
  color: var(--color-success-text);
}

.feedback-bubble__status--error {
  color: var(--color-danger-text);
}

.feedback-bubble__send {
  margin-left: auto;
  padding: 4px 12px;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--accent);
  color: var(--accent-contrast);
  font-family: inherit;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
}

.feedback-bubble__send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.feedback-pop-enter-active,
.feedback-pop-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.feedback-pop-enter-from,
.feedback-pop-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}
</style>
