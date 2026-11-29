<script setup lang="ts">
import { useFirstRunDataDir } from '../composables/useFirstRunDataDir'

const { visible, currentDir, busy, error, acceptDefault, chooseFolder } = useFirstRunDataDir()
</script>

<template>
  <div v-if="visible" class="firstrun-backdrop">
    <div class="firstrun-modal">
      <h2>Where should ARC-OSC Client keep your data?</h2>
      <p class="firstrun-body">
        Your settings, database, logs and downloaded models live in this folder. You can change it
        later from Settings.
      </p>
      <code class="firstrun-path">{{ currentDir || 'Resolving…' }}</code>
      <p v-if="error" class="firstrun-error">{{ error }}</p>
      <div class="firstrun-actions">
        <button class="btn btn-secondary" type="button" :disabled="busy" @click="chooseFolder">
          {{ busy ? 'Working…' : 'Choose a different folder…' }}
        </button>
        <button class="btn btn-primary" type="button" :disabled="busy" @click="acceptDefault">
          Use this folder
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.firstrun-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.firstrun-modal {
  width: min(560px, 90vw);
  padding: 24px;
  border-radius: var(--radius-lg, 12px);
  background: var(--surface-1, #1e1e1e);
  border: 1px solid var(--border-subtle, #333);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}

.firstrun-modal h2 {
  margin: 0 0 12px;
  font-size: 1.15rem;
}

.firstrun-body {
  margin: 0 0 12px;
  color: var(--text-secondary, #bbb);
  font-size: 0.9rem;
  line-height: 1.5;
}

.firstrun-path {
  display: block;
  padding: 10px 12px;
  border-radius: var(--radius-md, 8px);
  background: var(--surface-3, #2a2a2a);
  font-family: var(--font-mono, monospace);
  font-size: 0.85rem;
  word-break: break-all;
  color: var(--text-primary, #eee);
}

.firstrun-error {
  margin: 12px 0 0;
  color: var(--danger, #e74c3c);
  font-size: 0.85rem;
}

.firstrun-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}
</style>
