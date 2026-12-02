<template>
  <div class="page-view">
    <div class="header">
      <h1>Rave Safe</h1>
      <p>Coming soon - Lower system volume and screen brightness when an avatar parameter asks for a calmer moment</p>
    </div>
    <div class="card planning-banner">
      <span class="planning-badge">Planning</span>
      <div>
        <h3>This module is in planning</h3>
        <p>
          Rave Safe is a placeholder. Nothing on this page changes your volume or brightness yet —
          the controls below describe the intended behaviour so the module has a home while it is
          being built.
        </p>
      </div>
    </div>
    <div class="card">
      <h3>Planned behaviour</h3>
      <p class="section-hint">
        Watches an avatar OSC parameter and reduces sensory load on your own machine, then restores
        it when the parameter clears.
      </p>
      <ul class="plan-list">
        <li><strong>Trigger</strong> — an avatar parameter such as <code>/avatar/parameters/RaveSafe</code>, read the same way OSC Leash reads its parameters.</li>
        <li><strong>Volume</strong> — ramp the system output down rather than stepping it, so the change is less jarring.</li>
        <li><strong>Brightness</strong> — dim the screen alongside the volume.</li>
        <li><strong>Restore</strong> — return both to their previous levels when the trigger clears, and on app exit, so a crash never leaves the machine dimmed.</li>
      </ul>
    </div>
    <div class="card">
      <h3>Still to decide</h3>
      <p class="section-hint">Open questions captured from the original handoff.</p>
      <ul class="plan-list">
        <li>Trigger shape — a bool, or a 0..1 intensity that scales how far things are reduced?</li>
        <li>Which audio target — default output, VRChat's audio session only, or a chosen device?</li>
        <li>Brightness method — a gamma ramp (works on any monitor, shifts colour) or DDC/CI brightness (cleaner, monitor-dependent)?</li>
        <li>Whether it can run alongside OSC Leash, and whether it should also silence Whisper.</li>
      </ul>
    </div>
    <div class="card">
      <h3>Feature Not Available</h3>
      <p class="placeholder-note">
        This feature is planned for development and will be available in the future.
      </p>
    </div>
  </div>
</template>
<style scoped>
.planning-banner {
  display: flex;
  gap: var(--space-4);
  align-items: flex-start;
  border-left: 4px solid var(--color-warning);
}
.planning-badge {
  flex-shrink: 0;
  background: var(--color-warning);
  color: var(--text-inverse);
  font-size: var(--font-size-sm);
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-pill);
}
.planning-banner h3 {
  margin-top: 0;
}
.planning-banner p {
  margin-bottom: 0;
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}
.section-hint {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  margin: var(--space-2) 0;
}
.plan-list {
  margin: var(--space-2) 0 0;
  padding-left: var(--space-5);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-base);
}
.plan-list li {
  margin-bottom: var(--space-2);
}
.plan-list code {
  background: var(--surface-3);
  padding: 1px var(--space-1);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
}
.placeholder-note {
  color: var(--text-tertiary);
  text-align: center;
  padding: var(--space-5);
}
</style>
