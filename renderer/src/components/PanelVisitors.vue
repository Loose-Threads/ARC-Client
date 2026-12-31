<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useVisitorRoster, formatDuration, type VisitorEntry } from '../composables/useVisitorRoster'

/**
 * Inline visitor list for one panel.
 *
 * This replaced a fixed side panel with three tabs. The side panel was more chrome
 * than the feature warranted, and the tabs hid the live list behind a click. The
 * list now lives where the panel already is, so the owner reads it in place.
 *
 * History opens inline, inside the same card, rather than in a separate modal:
 * the owner reads a visitor's live row and their past sessions in one place. The
 * list is capped in height with its own scrollbar so 48 hours of ended sessions
 * never stretches the card down the page.
 *
 * Ban is never a bare one-click action. Both live and history rows go through a
 * confirm step. The duration is NOT chosen here: it comes from the server's
 * `panel_abuse.visitor_ban_max_hours` / `visitor_ban_default_hours`, which staff
 * tune from the admin panel. The server clamps every request and measures the
 * window from the visitor's last connection, so the confirm copy shows the
 * policy rather than a number this component invented.
 */
const props = defineProps<{
  panelId: string
  panelName: string
}>()

const {
  visitorsForPanel,
  historyForPanel,
  bans,
  banLimits,
  isNotifyEnabled,
  isPending,
  serverNow,
  refresh,
  disconnectVisitor,
  banVisitor,
  setNotify,
  submitFeedback,
  loading,
  hasLoaded
} = useVisitorRoster()

const expanded = ref(false)
const historyOpen = ref(false)
const pendingBan = ref<{ callsign: string; hours: number; fromHistory: boolean } | null>(null)
const nowMs = ref(serverNow())
let ticker: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  ticker = setInterval(() => { nowMs.value = serverNow() }, 1000)
})

onUnmounted(() => {
  if (ticker) clearInterval(ticker)
  ticker = null
})

const live = computed<VisitorEntry[]>(() => visitorsForPanel(props.panelId))
const history = computed<VisitorEntry[]>(() => historyForPanel(props.panelId))
const liveCount = computed(() => live.value.length)
const historyCount = computed(() => history.value.length)
const notifyOn = computed(() => isNotifyEnabled(props.panelId))

/** Callsigns with a live ban, so a row can show it is already blocked. */
const bannedCallsigns = computed<Set<string>>(() => {
  const set = new Set<string>()
  for (const ban of bans.value) {
    if (ban.callsign) set.add(ban.callsign)
  }
  return set
})

function isBanned(callsign: string): boolean {
  return bannedCallsigns.value.has(callsign)
}

/**
 * The owner's verdict on a connection, if they gave one.
 *
 * A verdict is a LABEL, not a moderation action — clicking thumbs-down records
 * an opinion and nothing else. The owner still has to ban explicitly. Keeping
 * the two separate means a mis-click cannot remove a visitor.
 */
function verdictOf(visitor: VisitorEntry): 'good' | 'abusive' | null {
  return visitor.verdict ?? null
}

/**
 * Record the owner's verdict, or switch it.
 *
 * Clicking the verdict that is already set is a no-op rather than a toggle: the
 * server has no "no opinion" state, and silently clearing a label would lose the
 * data the owner already contributed. Clicking the OTHER verdict switches it —
 * the server replaces the row rather than adding a second one.
 */
async function rate(visitor: VisitorEntry, verdict: 'good' | 'abusive'): Promise<void> {
  if (verdictOf(visitor) === verdict) return
  await submitFeedback(visitor.callsign, verdict)
}

/** A live row's duration, ticking locally between server pushes. */
function durationOf(visitor: VisitorEntry): number {
  if (!visitor.active) return visitor.durationSeconds
  return Math.max(0, Math.floor((nowMs.value - visitor.connectedAt) / 1000))
}

async function toggleExpanded(): Promise<void> {
  expanded.value = !expanded.value
  // Fetch on open: the pushed roster is authoritative, but a panel that has been
  // collapsed for a while should not show a stale list on the first paint.
  if (expanded.value) await refresh()
}

async function openHistory(): Promise<void> {
  historyOpen.value = true
  await refresh()
}

function closeHistory(): void {
  historyOpen.value = false
  pendingBan.value = null
}

function beginBan(callsign: string, fromHistory: boolean): void {
  // The duration is the staff-configured default. The server clamps it to
  // `visitor_ban_max_hours` and measures the window from the visitor's last
  // connection, so the label below is what will actually be applied.
  pendingBan.value = {
    callsign,
    hours: banLimits.value.defaultHours,
    fromHistory
  }
}

/** `1 hour` / `2 hours` / `30 minutes` — for the confirm copy. */
function formatBanWindow(hours: number): string {
  if (hours >= 1) {
    const rounded = Math.round(hours * 100) / 100
    return `${rounded} hour${rounded === 1 ? '' : 's'}`
  }
  const minutes = Math.max(1, Math.round(hours * 60))
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

/** Short form for the button label: `1h` / `30m`. */
function formatBanWindowShort(hours: number): string {
  if (hours >= 1) {
    const rounded = Math.round(hours * 100) / 100
    return `${rounded}h`
  }
  return `${Math.max(1, Math.round(hours * 60))}m`
}

function cancelBan(): void {
  pendingBan.value = null
}

async function confirmBan(): Promise<void> {
  const target = pendingBan.value
  pendingBan.value = null
  if (!target) return
  await banVisitor(target.callsign, target.hours)
}

async function onNotifyToggle(event: Event): Promise<void> {
  const checked = (event.target as HTMLInputElement).checked
  await setNotify(props.panelId, checked)
}
</script>

<template>
  <div class="panel-visitors">
    <button
      type="button"
      class="panel-visitors-summary"
      :aria-expanded="expanded"
      @click="toggleExpanded"
    >
      <span class="panel-visitors-chevron" :class="{ open: expanded }">›</span>
      <span class="panel-visitors-label">Visitors</span>
      <span class="panel-visitors-counts">
        <span :class="['count-live', { none: liveCount === 0 }]">{{ liveCount }} connected</span>
        <span class="count-sep">·</span>
        <span class="count-history">{{ historyCount }} in 48h</span>
      </span>
    </button>

    <div v-show="expanded" class="panel-visitors-body">
      <div class="panel-visitors-toolbar">
        <label class="panel-visitors-notify" title="Notify me when someone connects to this panel. You will see their callsign, never who they are.">
          <input type="checkbox" :checked="notifyOn" @change="onNotifyToggle" />
          <span>Notify on connect</span>
          <span class="info-dot" aria-hidden="true">i</span>
        </label>
        <button
          v-if="historyCount > 0"
          type="button"
          class="panel-visitors-history-toggle"
          @click="openHistory"
        >History ({{ historyCount }})</button>
      </div>

      <p v-if="!hasLoaded && loading" class="panel-visitors-empty">Loading…</p>
      <p v-else-if="liveCount === 0" class="panel-visitors-empty">Nobody is connected right now.</p>

      <ul v-else class="visitor-rows">
        <li v-for="visitor in live" :key="visitor.callsign" class="visitor-row">
          <div class="visitor-row-main">
            <span class="visitor-callsign">{{ visitor.callsign }}</span>
            <span class="visitor-meta">
              {{ formatDuration(durationOf(visitor)) }} · {{ visitor.interactions }} interaction{{ visitor.interactions === 1 ? '' : 's' }}
            </span>
          </div>
          <div class="visitor-row-actions">
            <button
              type="button"
              class="visitor-btn visitor-btn-verdict"
              :class="{ 'active': verdictOf(visitor) === 'good', 'active-good': verdictOf(visitor) === 'good' }"
              :disabled="isPending(visitor.callsign)"
              title="Mark this connection as good, helps tune what counts as abuse"
              aria-label="Mark this connection as good"
              :aria-pressed="verdictOf(visitor) === 'good'"
              @click="rate(visitor, 'good')"
            >👍</button>
            <button
              type="button"
              class="visitor-btn visitor-btn-verdict"
              :class="{ 'active': verdictOf(visitor) === 'abusive', 'active-abusive': verdictOf(visitor) === 'abusive' }"
              :disabled="isPending(visitor.callsign)"
              title="Mark this connection as abusive, helps tune what counts as abuse"
              aria-label="Mark this connection as abusive"
              :aria-pressed="verdictOf(visitor) === 'abusive'"
              @click="rate(visitor, 'abusive')"
            >👎</button>
            <button
              type="button"
              class="visitor-btn"
              :disabled="isPending(visitor.callsign)"
              @click="disconnectVisitor(visitor.callsign)"
            >Disconnect</button>
            <button
              type="button"
              class="visitor-btn visitor-btn-danger"
              :disabled="isPending(visitor.callsign) || isBanned(visitor.callsign)"
              :title="`Ban this visitor for ${formatBanWindow(banLimits.defaultHours)}`"
              @click="beginBan(visitor.callsign, false)"
            >{{ isBanned(visitor.callsign) ? 'Banned' : `Ban ${formatBanWindowShort(banLimits.defaultHours)}` }}</button>
          </div>
        </li>
      </ul>

      <!-- Live ban confirm: two deliberate clicks. -->
      <div v-if="pendingBan && !pendingBan.fromHistory" class="visitor-ban-confirm">
        <p>
          Ban <strong>{{ pendingBan.callsign }}</strong> from all your panels for {{ formatBanWindow(pendingBan.hours) }}?
        </p>
        <div class="visitor-ban-actions">
          <button type="button" class="visitor-btn" @click="cancelBan">Cancel</button>
          <button type="button" class="visitor-btn visitor-btn-danger" @click="confirmBan">Ban</button>
        </div>
      </div>
    </div>

    <!-- History: inline in the card, capped height with its own scrollbar so a
         long list never stretches the panel card. -->
    <div v-if="historyOpen" class="panel-visitors-history">
      <header class="panel-visitors-history-header">
        <div>
          <span class="panel-visitors-history-title">Visitor history</span>
          <span class="panel-visitors-history-sub">{{ panelName }} · last 48 hours</span>
        </div>
        <button type="button" class="panel-visitors-history-close" aria-label="Close history" @click="closeHistory">×</button>
      </header>

      <p v-if="historyCount === 0" class="panel-visitors-empty">No recent connections.</p>

      <ul v-else class="visitor-rows visitor-history-list">
        <li v-for="visitor in history" :key="visitor.callsign" class="visitor-row visitor-row-history">
          <div class="visitor-row-main">
            <span class="visitor-callsign">{{ visitor.callsign }}</span>
            <span class="visitor-meta">
              {{ formatDuration(visitor.durationSeconds) }} · {{ visitor.interactions }} interaction{{ visitor.interactions === 1 ? '' : 's' }}
            </span>
          </div>
          <div class="visitor-row-actions">
            <button
              type="button"
              class="visitor-btn visitor-btn-verdict"
              :class="{ 'active': verdictOf(visitor) === 'good', 'active-good': verdictOf(visitor) === 'good' }"
              :disabled="isPending(visitor.callsign)"
              title="Mark this connection as good, helps tune what counts as abuse"
              aria-label="Mark this connection as good"
              :aria-pressed="verdictOf(visitor) === 'good'"
              @click="rate(visitor, 'good')"
            >👍</button>
            <button
              type="button"
              class="visitor-btn visitor-btn-verdict"
              :class="{ 'active': verdictOf(visitor) === 'abusive', 'active-abusive': verdictOf(visitor) === 'abusive' }"
              :disabled="isPending(visitor.callsign)"
              title="Mark this connection as abusive, helps tune what counts as abuse"
              aria-label="Mark this connection as abusive"
              :aria-pressed="verdictOf(visitor) === 'abusive'"
              @click="rate(visitor, 'abusive')"
            >👎</button>
            <button
              type="button"
              class="visitor-btn visitor-btn-danger"
              :disabled="isPending(visitor.callsign) || isBanned(visitor.callsign)"
              :title="`Ban this visitor for ${formatBanWindow(banLimits.defaultHours)}`"
              @click="beginBan(visitor.callsign, true)"
            >{{ isBanned(visitor.callsign) ? 'Banned' : `Ban ${formatBanWindowShort(banLimits.defaultHours)}` }}</button>
          </div>
        </li>
      </ul>

      <div v-if="pendingBan && pendingBan.fromHistory" class="visitor-ban-confirm">
        <p>
          Ban <strong>{{ pendingBan.callsign }}</strong> from all your panels for {{ formatBanWindow(pendingBan.hours) }}?
        </p>
        <div class="visitor-ban-actions">
          <button type="button" class="visitor-btn" @click="cancelBan">Cancel</button>
          <button type="button" class="visitor-btn visitor-btn-danger" @click="confirmBan">Ban</button>
        </div>
      </div>

      <footer v-if="bans.length > 0" class="panel-visitors-history-footer">
        <span class="panel-visitors-history-footer-label">Active bans</span>
        <span class="panel-visitors-history-footer-count">{{ bans.length }}</span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.panel-visitors {
  margin-top: 0.6rem;
  border-top: 1px solid var(--border-subtle, #2f2f3d);
  padding-top: 0.55rem;
}

.panel-visitors-summary {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: 100%;
  padding: 0.3rem 0.15rem;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 0.76rem;
  text-align: left;
}

.panel-visitors-chevron {
  display: inline-block;
  transition: transform 0.18s ease;
  opacity: 0.7;
}

.panel-visitors-chevron.open {
  transform: rotate(90deg);
}

.panel-visitors-label {
  font-weight: 600;
}

.panel-visitors-counts {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  opacity: 0.8;
}

.count-live {
  color: var(--color-success, #4ade80);
}

.count-live.none {
  color: inherit;
  opacity: 0.6;
}

.count-sep {
  opacity: 0.4;
}

.panel-visitors-body {
  padding: 0.35rem 0.15rem 0.2rem;
}

.panel-visitors-toolbar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0.45rem;
}

.panel-visitors-notify {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.7rem;
  cursor: pointer;
  opacity: 0.9;
}

.info-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  border: 1px solid currentColor;
  font-size: 0.55rem;
  font-style: italic;
  opacity: 0.55;
}

.panel-visitors-history-toggle {
  margin-left: auto;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 0.68rem;
  opacity: 0.7;
  cursor: pointer;
  text-decoration: underline;
}

.panel-visitors-empty {
  margin: 0.25rem 0 0.1rem;
  font-size: 0.72rem;
  opacity: 0.6;
}

.visitor-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.visitor-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.45rem;
  border-radius: 6px;
  background: var(--surface-raised, rgba(255, 255, 255, 0.035));
  /* Four controls plus a callsign do not fit on one line in a narrow card, so
     the actions drop to their own line instead of squeezing the meta text into
     a wrap. */
  flex-wrap: wrap;
}

.visitor-row-history {
  opacity: 0.75;
}

.visitor-row-main {
  display: flex;
  flex-direction: column;
  gap: 0.05rem;
  min-width: 0;
  flex: 1 1 8rem;
}

.visitor-callsign {
  font-size: 0.78rem;
  font-weight: 600;
}

.visitor-meta {
  font-size: 0.68rem;
  opacity: 0.7;
  white-space: nowrap;
}

.visitor-row-actions {
  display: flex;
  gap: 0.3rem;
  flex-shrink: 0;
  margin-left: auto;
}

.visitor-btn {
  padding: 0.22rem 0.5rem;
  font-size: 0.68rem;
  border-radius: 5px;
  border: 1px solid var(--border-subtle, #3a3a4a);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.visitor-btn:hover:not(:disabled) {
  background: var(--surface-hover, rgba(255, 255, 255, 0.07));
}

.visitor-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.visitor-btn-danger {
  border-color: var(--color-danger, #dc4646);
  color: var(--color-danger, #dc4646);
}

/* Verdict buttons are a label, not an action — they sit quieter than the
   moderation buttons beside them so a mis-click is less likely. */
.visitor-btn-verdict {
  padding: 0.22rem 0.35rem;
  font-size: 0.72rem;
  line-height: 1;
  opacity: 0.55;
}

.visitor-btn-verdict:hover:not(:disabled) {
  opacity: 1;
}

/* The chosen verdict must be unmistakable at a glance.
   The previous version tinted the button at 20% and set `color`, but the button
   content is an EMOJI — emoji render in their own colour and ignore `color`
   entirely, so the only cue was a faint background wash that read as a hover.
   The selection is now carried by a solid fill, a ring, and a check badge, none
   of which depend on the glyph's colour.

   These selectors are deliberately as specific as `.visitor-btn:hover:not(:disabled)`
   above. At a lower specificity the hover rule won and repainted the button grey
   the moment the pointer was still over it after the click. */
.visitor-btn-verdict.active {
  opacity: 1;
  position: relative;
  font-weight: 600;
}

.visitor-btn-verdict.active::after {
  content: '✓';
  position: absolute;
  top: -0.4rem;
  right: -0.4rem;
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  font-size: 0.55rem;
  line-height: 0.85rem;
  text-align: center;
  color: #0b0b12;
  font-weight: 700;
}

.visitor-btn-verdict.active-good,
.visitor-btn-verdict.active-good:hover:not(:disabled) {
  border-color: var(--color-success, #4ade80);
  background: color-mix(in srgb, var(--color-success, #4ade80) 42%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-success, #4ade80) 45%, transparent);
}

.visitor-btn-verdict.active-good::after {
  background: var(--color-success, #4ade80);
}

.visitor-btn-verdict.active-abusive,
.visitor-btn-verdict.active-abusive:hover:not(:disabled) {
  border-color: var(--color-danger, #dc4646);
  background: color-mix(in srgb, var(--color-danger, #dc4646) 42%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-danger, #dc4646) 45%, transparent);
}

.visitor-btn-verdict.active-abusive::after {
  background: var(--color-danger, #dc4646);
}

.visitor-ban-confirm {
  margin-top: 0.5rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--color-danger, #dc4646);
  border-radius: 6px;
  font-size: 0.72rem;
}

.visitor-ban-confirm p {
  margin: 0 0 0.45rem;
}

.visitor-ban-actions {
  display: flex;
  gap: 0.35rem;
  justify-content: flex-end;
}

.panel-visitors-history {
  margin-top: 0.5rem;
  padding: 0.5rem 0.55rem 0.45rem;
  border: 1px solid var(--border-subtle, #3a3a4a);
  border-radius: 7px;
  background: var(--surface-raised, rgba(255, 255, 255, 0.03));
}

.panel-visitors-history-header {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin-bottom: 0.45rem;
}

.panel-visitors-history-title {
  display: block;
  font-size: 0.76rem;
  font-weight: 600;
}

.panel-visitors-history-sub {
  display: block;
  margin-top: 0.05rem;
  font-size: 0.66rem;
  opacity: 0.6;
}

.panel-visitors-history-close {
  margin-left: auto;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 1rem;
  line-height: 1;
  opacity: 0.6;
  cursor: pointer;
}

.panel-visitors-history-close:hover {
  opacity: 1;
}

/* The list is the only scrolling region, so the header and footer stay put. */
.visitor-history-list {
  max-height: 13rem;
  overflow-y: auto;
  padding-right: 0.25rem;
  scrollbar-width: thin;
}

.visitor-history-list::-webkit-scrollbar {
  width: 6px;
}

.visitor-history-list::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: var(--border-subtle, #3a3a4a);
}

.panel-visitors-history-footer {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-top: 0.45rem;
  padding-top: 0.4rem;
  border-top: 1px solid var(--border-subtle, #2f2f3d);
  font-size: 0.66rem;
  opacity: 0.75;
}

.panel-visitors-history-footer-label {
  font-weight: 600;
}

.panel-visitors-history-footer-count {
  padding: 0 0.3rem;
  border-radius: 4px;
  background: var(--surface-raised, rgba(255, 255, 255, 0.06));
}

@media (prefers-reduced-motion: reduce) {
  .panel-visitors-chevron {
    transition: none;
  }
}
</style>
