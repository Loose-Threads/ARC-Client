<template>
  <div class="page-view">
    <div class="header">
      <h1>ARC Presets</h1>
      <p>Save and recall avatar states from VRChat - planned</p>
    </div>

    <div class="card">
      <h3>Planned Feature</h3>
      <p class="presets-lead">
        ARC Presets will capture the current state of your avatar's parameters and let you
        recall it later, either from this page or from inside VRChat.
      </p>
      <ul class="presets-list">
        <li>
          <strong>Save a snapshot</strong> - stores your avatar's current parameter values
          server-side so a look survives avatar swaps and client restarts.
        </li>
        <li>
          <strong>Load a snapshot</strong> - applies a saved state back onto the avatar.
        </li>
        <li>
          <strong>Multiple slots</strong> - keep several presets and pick which one is active.
        </li>
        <li>
          <strong>Triggered from VRChat</strong> - dedicated ARCOSC avatar parameters will
          drive save, load, and slot selection without opening this window.
        </li>
        <li>
          <strong>Hot reload</strong> - edits apply without restarting the client or rejoining
          the world.
        </li>
      </ul>
      <p class="presets-note">
        Nothing is configurable yet. This page is a placeholder so the module has a home
        while the server-side state store is built.
      </p>
    </div>
  </div>
</template>

<style scoped>
.presets-lead {
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  margin-bottom: var(--space-3);
}

.presets-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0 0 var(--space-3) 0;
  padding-left: var(--space-4);
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}

.presets-list strong {
  color: var(--text-primary);
}

.presets-note {
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
  padding-top: var(--space-3);
  border-top: var(--hairline) solid var(--border-subtle);
}
</style>
